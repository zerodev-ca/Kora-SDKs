const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");

class Kora {
    secure(url) {
        let parsed;
        try {
            parsed = new URL(String(url));
        } catch {
            throw new Error(`Kora url must use https: ${url}`);
        }
        if (parsed.protocol === "https:") return;
        if (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) return;
        throw new Error(`Kora url must use https (http is allowed only for localhost): ${url}`);
    }

    endpoint(config, path) {
        return `${String(config.url).replace(/\/+$/, "").replace(/\/api\/v1$/, "")}/api/v1${path}`;
    }

    send(config, method, path, body) {
        return new Promise((resolve, reject) => {
            try {
                this.secure(config.url);
            } catch (error) {
                reject(error);
                return;
            }
            const payload = body === undefined ? "" : JSON.stringify(body);
            const target = new URL(this.endpoint(config, path));
            const request = (target.protocol === "https:" ? https : http).request(target, {
                method,
                headers: { "content-type": "application/json", accept: "application/json", "content-length": Buffer.byteLength(payload), ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
                timeout: 15000
            }, response => {
                const chunks = [];
                response.on("data", chunk => chunks.push(chunk));
                response.on("error", reject);
                response.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    try {
                        resolve({ status: response.statusCode, signature: response.headers["x-kora-signature"], text, data: text.startsWith("{") ? JSON.parse(text) : {} });
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            request.on("error", reject);
            request.on("timeout", () => request.destroy(new Error("Kora timed out")));
            request.end(payload);
        });
    }

    fail(reply) {
        return Object.assign(new Error(typeof reply.data.error === "string" ? reply.data.error : `Kora answered with status ${reply.status}`), { status: reply.status });
    }

    verified(config, reply) {
        if (!config.publicKey) return true;
        try {
            return typeof reply.signature === "string" && crypto.verify(null, Buffer.from(reply.text, "utf8"), crypto.createPublicKey(config.publicKey), Buffer.from(reply.signature, "base64"));
        } catch {
            return false;
        }
    }

    device() {
        const saved = GetResourceKvpString("kora_device");
        if (saved) return saved;
        const id = crypto.randomBytes(16).toString("hex");
        SetResourceKvp("kora_device", id);
        return id;
    }

    has(license, addon) {
        if (!license) return false;
        return Array.isArray(license.addon_codes) ? license.addon_codes.includes(addon) : license.addons.some(entry => entry.code === addon);
    }

    async check(config, path, body) {
        if (!config.publicKey) throw Object.assign(new Error("A publicKey is required to verify Kora responses"), { status: 0 });
        const nonce = crypto.randomBytes(16).toString("hex");
        const sent = { ...(config.device ? { hwid: this.device() } : {}), ...(config.fields ? config.fields : {}), ...body, nonce };
        const reply = await this.send(config, "POST", path, sent);
        if (reply.status === 429 || reply.status >= 500) throw this.fail(reply);
        if (!this.verified(config, reply)) throw Object.assign(new Error("Response signature verification failed"), { status: reply.status });
        if (config.publicKey && reply.data.nonce !== nonce) throw Object.assign(new Error("Response does not match this request. Kora may need an update"), { status: reply.status });
        if (config.publicKey && reply.data.hwid !== undefined && reply.data.hwid !== sent.hwid) throw Object.assign(new Error("Response was made for another device"), { status: reply.status });
        return reply.data;
    }

    validate(config, key, product) {
        const name = product ? product : config.product;
        return this.check(config, "/licenses/validate", { license_key: key, ...(name ? { product_name: name } : {}) });
    }

    activate(config, key, product) {
        const name = product ? product : config.product;
        return this.check(config, "/licenses/activate", { license_key: key, ...(name ? { product_name: name } : {}) });
    }

    deactivate(config, key) {
        return this.check(config, "/licenses/deactivate", { license_key: key });
    }

    offline(config, file) {
        const [payload, signature] = String(file).trim().split(".");
        if (!config.publicKey || !payload || !signature) throw new Error("Offline license needs a publicKey and a well-formed file");
        const text = Buffer.from(payload, "base64url").toString("utf8");
        if (!crypto.verify(null, Buffer.from(text, "utf8"), crypto.createPublicKey(config.publicKey), Buffer.from(signature, "base64url"))) throw new Error("Offline license signature verification failed");
        const license = JSON.parse(text);
        if (!(Date.parse(license.refresh_after) >= Date.now())) throw new Error("Offline license needs a refresh");
        if (license.expires_at !== null && !(Date.parse(license.expires_at) >= Date.now())) throw new Error("Offline license expired");
        return license;
    }

    async call(config, method, path, body) {
        const reply = await this.send(config, method, path, body);
        if (reply.status >= 400) throw this.fail(reply);
        return reply.data;
    }

    async forward(config, id, data) {
        const reply = await this.send(config, "POST", `/forward/${encodeURIComponent(id)}`, data ? data : {});
        if (reply.signature !== undefined && !this.verified(config, reply)) throw Object.assign(new Error("Response signature verification failed"), { status: reply.status });
        if (reply.status >= 400) throw Object.assign(new Error(typeof reply.data.message === "string" ? reply.data.message : typeof reply.data.error === "string" ? reply.data.error : `Kora answered with status ${reply.status}`), { status: reply.status });
        return reply.data;
    }

    latest(config, product, channel) {
        const name = product ? product : config.product;
        const search = this.query({ ...(name ? { product_name: name } : {}), ...(channel ? { channel } : {}) });
        return this.call(config, "GET", `/downloads/latest${search ? `?${search}` : ""}`);
    }

    download(url) {
        return new Promise((resolve, reject) => {
            let target;
            try {
                this.secure(url);
                target = new URL(url);
            } catch (error) {
                reject(error);
                return;
            }
            const request = (target.protocol === "https:" ? https : http).get(target, { timeout: 15000 }, response => {
                if (response.statusCode >= 400) {
                    response.resume();
                    reject(Object.assign(new Error(`Downloading the update failed with status ${response.statusCode}`), { status: response.statusCode }));
                    return;
                }
                const chunks = [];
                response.on("data", chunk => chunks.push(chunk));
                response.on("error", reject);
                response.on("end", () => resolve(Buffer.concat(chunks)));
            });
            request.on("error", reject);
            request.on("timeout", () => request.destroy(new Error("Update download timed out")));
        });
    }

    async update(config, path, current, info, channel) {
        const meta = info ? info : await this.latest(config, config.product, channel);
        if (current && current === meta.version) return { updated: false, version: meta.version, path };
        const algorithm = meta.sha256 ? "sha256" : meta.md5 ? "md5" : null;
        if (!algorithm) throw new Error("Update metadata has no checksum to verify");
        const bytes = await this.download(meta.download);
        const expected = algorithm === "sha256" ? meta.sha256 : meta.md5;
        if (crypto.createHash(algorithm).update(bytes).digest("hex").toLowerCase() !== String(expected).toLowerCase()) throw new Error(`Update ${algorithm} checksum did not match`);
        const temp = `${path}.kora-new`;
        const backup = `${path}.kora-old`;
        fs.writeFileSync(temp, bytes);
        const had = fs.existsSync(path);
        try {
            if (had) fs.chmodSync(temp, fs.statSync(path).mode);
            if (had) fs.renameSync(path, backup);
            fs.renameSync(temp, path);
        } catch (error) {
            if (fs.existsSync(temp)) fs.unlinkSync(temp);
            if (had && !fs.existsSync(path) && fs.existsSync(backup)) fs.renameSync(backup, path);
            throw error;
        }
        try {
            if (had) fs.unlinkSync(backup);
        } catch {
            return { updated: true, version: meta.version, path };
        }
        return { updated: true, version: meta.version, path };
    }

    query(values) {
        return new URLSearchParams(values ? Object.entries(values).map(([key, value]) => [key, String(value)]) : []).toString();
    }

    async page(config, path, values, rows) {
        const data = await this.call(config, "GET", `${path}?${this.query(values)}`);
        return { total: data.total, rows: data[rows] };
    }

    async resource(config, name, single, action, args, rows = name) {
        const path = `/${name}/${encodeURIComponent(String(args.id))}`;
        switch (action) {
            case "list":
                return this.page(config, `/${name}`, args.query, rows);
            case "get":
                return this.call(config, "GET", path);
            case "create":
                return (await this.call(config, "POST", `/${name}`, args.fields))[single];
            case "update":
                return (await this.call(config, "PATCH", path, args.fields))[single];
            case "delete":
                return this.call(config, "DELETE", args.force ? `${path}?force=true` : path);
            case "merge":
                return (await this.call(config, "POST", `${path}/merge`, { customer_id: args.customer_id })).customer;
            case "exclude":
                return this.call(config, "POST", "/rules/me", { type: args.type ? args.type : "ip" });
            case "entries":
                return this.page(config, "/licenses/whitelists", { license_id: args.license_id }, "whitelists");
            case "add":
                return (await this.call(config, "POST", "/licenses/whitelists", { license_id: args.license_id, group: args.group, value: args.value })).entry;
            case "remove":
                return this.call(config, "DELETE", `/licenses/whitelists/${encodeURIComponent(String(args.id))}`);
            case "reset":
                return this.call(config, "POST", "/licenses/whitelists/reset", args.group ? { license_id: args.license_id, group: args.group } : { license_id: args.license_id });
            case "attach":
            case "detach":
                return (await this.call(config, "POST", `/whitelists/${action}`, { product_id: args.product_id, group: args.group })).product;
            default:
                throw new Error(`Unknown action ${action}`);
        }
    }

    reply(promise, callback) {
        promise.then(data => callback(true, data), error => callback(false, { message: error.message, status: error.status ? error.status : 0 }));
    }
}

const kora = new Kora();

exports("validate", (config, key, callback, product) => kora.reply(kora.validate(config, key, product), (success, data) => callback(success && data.valid === true, data)));
exports("activate", (config, key, callback, product) => kora.reply(kora.activate(config, key, product), (success, data) => callback(success && data.valid === true, data)));
exports("deactivate", (config, key, callback) => kora.reply(kora.deactivate(config, key), (success, data) => callback(success && data.success === true, data)));
exports("offline", (config, file, callback) => kora.reply(Promise.resolve().then(() => kora.offline(config, file)), callback));
exports("forward", (config, id, data, callback) => kora.reply(kora.forward(config, id, data), (success, result) => callback(success && result.ok === true, result)));
exports("latest", (config, callback, product, channel) => kora.reply(kora.latest(config, product, channel), callback));
exports("update", (config, path, callback, current, info, channel) => kora.reply(kora.update(config, path, current, info, channel), callback));
exports("device", () => kora.device());
exports("has", (license, addon) => kora.has(license, addon));
exports("licenses", (config, action, args, callback) => kora.reply(kora.resource(config, "licenses", "license", action, args), callback));
exports("products", (config, action, args, callback) => kora.reply(kora.resource(config, "products", "product", action, args), callback));
exports("customers", (config, action, args, callback) => kora.reply(kora.resource(config, "customers", "customer", action, args), callback));
exports("addons", (config, action, args, callback) => kora.reply(kora.resource(config, "addons", "addon", action, args), callback));
exports("policies", (config, action, args, callback) => kora.reply(kora.resource(config, "policies", "policy", action, args), callback));
exports("rules", (config, action, args, callback) => kora.reply(kora.resource(config, "rules", "rule", action, args), callback));
exports("whitelists", (config, action, args, callback) => kora.reply(kora.resource(config, "whitelists/groups", "group", action, args, "groups"), callback));
exports("validations", (config, query, callback) => kora.reply(kora.page(config, "/validations", query, "validations"), callback));
exports("statuses", (config, query, callback) => kora.reply(kora.page(config, "/statuses", query, "statuses"), callback));
exports("fields", (config, callback) => kora.reply(kora.call(config, "GET", "/fields").then(data => ({ name_format: data.name_format, notes: data.notes, total: data.total, fields: data.fields })), callback));
