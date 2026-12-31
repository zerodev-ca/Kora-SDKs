import { createHash, randomBytes } from "crypto";
import { chmodSync, existsSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { Device } from "./device.js";
import { KoraError } from "./error.js";
import { Listing, Resource, query, type Transport } from "./resource.js";
import { Signature } from "./signature.js";
import type { Addon, AddonInput, ClientOptions, Customer, CustomerFields, CustomerInput, DeactivationResponse, ForwardResponse, License, LicenseInput, OfflineLicense, Page, Policy, PolicyInput, Product, ProductInput, Rule, RuleInput, Status, UpdateInfo, UpdateOptions, UpdateResult, ValidatedLicense, ValidationLog, ValidationResponse, WhitelistEntry, WhitelistGroup, WhitelistGroupInput } from "./types.js";

type Reply = { status: number; text: string; signature: string | null; data: Record<string, unknown> };

function secure(url: string): void {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new KoraError(`Kora url is not a valid URL: ${url}`, 0);
    }
    if (parsed.protocol === "https:") return;
    if (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) return;
    throw new KoraError(`Kora url must use https (http is allowed only for localhost): ${url}`, 0);
}

class Rules extends Resource<Rule, RuleInput> {
    exclude(type: Rule["type"] = "ip"): Promise<Rule> {
        return this.transport.call<Rule>("POST", "/rules/me", { type });
    }
}

class Whitelists extends Resource<WhitelistGroup, WhitelistGroupInput> {
    async entries(license: number | string): Promise<Page<WhitelistEntry>> {
        const data = await this.transport.call<{ total: number; whitelists: WhitelistEntry[] }>("GET", `/licenses/whitelists${query({ license_id: license })}`);
        return { total: data.total, rows: data.whitelists };
    }

    async add(license: number | string, group: string, value: string): Promise<WhitelistEntry> {
        return (await this.transport.call<{ entry: WhitelistEntry }>("POST", "/licenses/whitelists", { license_id: license, group, value })).entry;
    }

    async remove(entry: number | string): Promise<void> {
        await this.transport.call("DELETE", `/licenses/whitelists/${encodeURIComponent(String(entry))}`);
    }

    async reset(license: number | string, group?: string): Promise<void> {
        await this.transport.call("POST", "/licenses/whitelists/reset", group === undefined ? { license_id: license } : { license_id: license, group });
    }

    async attach(product: number | string, group: string): Promise<Pick<Product, "id" | "name"> & { whitelist_groups: string[] }> {
        return (await this.transport.call<{ product: Pick<Product, "id" | "name"> & { whitelist_groups: string[] } }>("POST", "/whitelists/attach", { product_id: product, group })).product;
    }

    async detach(product: number | string, group: string): Promise<Pick<Product, "id" | "name"> & { whitelist_groups: string[] }> {
        return (await this.transport.call<{ product: Pick<Product, "id" | "name"> & { whitelist_groups: string[] } }>("POST", "/whitelists/detach", { product_id: product, group })).product;
    }
}

export class Client implements Transport {
    readonly licenses: Resource<License, LicenseInput>;
    readonly products: Resource<Product, ProductInput>;
    readonly customers: Resource<Customer, CustomerInput>;
    readonly addons: Resource<Addon, AddonInput>;
    readonly policies: Resource<Policy, PolicyInput>;
    readonly rules: Rules;
    readonly whitelists: Whitelists;
    readonly validations: Listing<ValidationLog>;
    readonly statuses: Listing<Status>;
    private options: ClientOptions;
    private signature: Signature;

    constructor(options: ClientOptions) {
        secure(options.url);
        this.options = options;
        this.signature = new Signature();
        this.licenses = new Resource(this, "licenses", "licenses", "license");
        this.products = new Resource(this, "products", "products", "product");
        this.customers = new Resource(this, "customers", "customers", "customer");
        this.addons = new Resource(this, "addons", "addons", "addon");
        this.policies = new Resource(this, "policies", "policies", "policy");
        this.rules = new Rules(this, "rules", "rules", "rule");
        this.whitelists = new Whitelists(this, "whitelists/groups", "groups", "group");
        this.validations = new Listing(this, "validations", "validations");
        this.statuses = new Listing(this, "statuses", "statuses");
    }

    url(path: string): string {
        return `${this.options.url.replace(/\/+$/, "").replace(/\/api\/v1$/, "")}/api/v1${path}`;
    }

    private async send(method: string, path: string, body?: unknown): Promise<Reply> {
        const response = await fetch(this.url(path), {
            method,
            headers: {
                "content-type": "application/json",
                accept: "application/json",
                ...(this.options.apiKey !== undefined && this.options.apiKey.length > 0 ? { authorization: `Bearer ${this.options.apiKey}` } : {})
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(this.options.timeoutMs !== undefined ? this.options.timeoutMs : 15000)
        });
        const text = await response.text();
        return { status: response.status, text, signature: response.headers.get("x-kora-signature"), data: text.startsWith("{") ? JSON.parse(text) : {} };
    }

    private fail(reply: Reply): never {
        throw new KoraError(typeof reply.data.error === "string" ? reply.data.error : `Kora answered with status ${reply.status}`, reply.status);
    }

    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
        const reply = await this.send(method, path, body);
        if (reply.status >= 400) this.fail(reply);
        return reply.data as T;
    }

    private async check(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        if (this.options.publicKey === undefined || this.options.publicKey.length === 0) throw new KoraError("A publicKey is required to verify Kora responses", 0);
        const nonce = randomBytes(16).toString("hex");
        const sent: Record<string, unknown> = { ...(this.options.device === true ? { hwid: this.device() } : {}), ...body, nonce };
        const reply = await this.send("POST", path, sent);
        if (reply.status === 429 || reply.status >= 500) this.fail(reply);
        if (!this.signature.verify(reply.text, reply.signature, this.options.publicKey)) throw new KoraError("Response signature verification failed", reply.status);
        if (reply.data.nonce !== nonce) throw new KoraError("Response does not match this request. Kora may need an update", reply.status);
        if (reply.data.hwid !== undefined && reply.data.hwid !== sent.hwid) throw new KoraError("Response was made for another device", reply.status);
        return reply.data;
    }

    device(): string {
        return new Device().id(this.options.folder !== undefined ? this.options.folder : process.cwd());
    }

    has(license: ValidatedLicense | OfflineLicense | null, addon: string): boolean {
        if (license === null) return false;
        if ("addon_codes" in license) return license.addon_codes.includes(addon);
        return license.addons.some(entry => typeof entry !== "string" && entry.code === addon);
    }

    private body(key: string, product: string | undefined, fields: Record<string, unknown>): Record<string, unknown> {
        const name = product !== undefined ? product : this.options.product;
        return { ...fields, license_key: key, ...(name !== undefined ? { product_name: name } : {}) };
    }

    async validate(key: string, product?: string, fields: Record<string, unknown> = {}): Promise<ValidationResponse> {
        return await this.check("/licenses/validate", this.body(key, product, fields)) as unknown as ValidationResponse;
    }

    async activate(key: string, product?: string, fields: Record<string, unknown> = {}): Promise<ValidationResponse> {
        return await this.check("/licenses/activate", this.body(key, product, fields)) as unknown as ValidationResponse;
    }

    async deactivate(key: string, fields: Record<string, unknown> = {}): Promise<DeactivationResponse> {
        return await this.check("/licenses/deactivate", { ...fields, license_key: key }) as unknown as DeactivationResponse;
    }

    async forward<T = unknown>(id: string, data: Record<string, unknown> = {}): Promise<ForwardResponse<T>> {
        const reply = await this.send("POST", `/forward/${encodeURIComponent(id)}`, data);
        if (reply.signature !== null && this.options.publicKey !== undefined && this.options.publicKey.length > 0 && !this.signature.verify(reply.text, reply.signature, this.options.publicKey)) {
            throw new KoraError("Response signature verification failed", reply.status);
        }
        if (reply.status >= 400) throw new KoraError(typeof reply.data.message === "string" ? reply.data.message : typeof reply.data.error === "string" ? reply.data.error : `Kora answered with status ${reply.status}`, reply.status);
        return reply.data as unknown as ForwardResponse<T>;
    }

    async file(id: number | string): Promise<string> {
        const reply = await this.send("GET", `/licenses/${encodeURIComponent(String(id))}/file`);
        if (reply.status >= 400) this.fail(reply);
        return reply.text.trim();
    }

    offline(file: string): OfflineLicense {
        if (this.options.publicKey === undefined || this.options.publicKey.length === 0) throw new KoraError("A publicKey is required to read offline licenses", 0);
        const [payload, signature] = file.trim().split(".");
        if (payload === undefined || signature === undefined) throw new KoraError("Offline license file is malformed", 0);
        const text = Buffer.from(payload, "base64url").toString("utf8");
        if (!this.signature.verify(text, Buffer.from(signature, "base64url").toString("base64"), this.options.publicKey)) throw new KoraError("Offline license signature verification failed", 0);
        const license = JSON.parse(text) as OfflineLicense;
        if (!(Date.parse(license.refresh_after) >= Date.now())) throw new KoraError("Offline license needs a refresh", 0);
        if (license.expires_at !== null && !(Date.parse(license.expires_at) >= Date.now())) throw new KoraError("Offline license expired", 0);
        return license;
    }

    async latest(product?: string, channel?: string): Promise<UpdateInfo> {
        const name = product !== undefined ? product : this.options.product;
        return await this.call<UpdateInfo>("GET", `/downloads/latest${query({ product_name: name, channel })}`);
    }

    async update(path: string, options: UpdateOptions = {}): Promise<UpdateResult> {
        const info = options.info !== undefined ? options.info : await this.latest(options.product, options.channel);
        if (options.current !== undefined && options.current === info.version) return { updated: false, version: info.version, path };
        secure(info.download);
        const algorithm = info.sha256 !== undefined && info.sha256.length > 0 ? "sha256" : info.md5 !== undefined && info.md5.length > 0 ? "md5" : null;
        if (algorithm === null) throw new KoraError("Update metadata has no checksum to verify", 0);
        const response = await fetch(info.download, { signal: AbortSignal.timeout(this.options.timeoutMs !== undefined ? this.options.timeoutMs : 15000) });
        if (!response.ok) throw new KoraError(`Downloading the update failed with status ${response.status}`, response.status);
        const bytes = Buffer.from(await response.arrayBuffer());
        const expected = (algorithm === "sha256" ? info.sha256 : info.md5) as string;
        if (createHash(algorithm).update(bytes).digest("hex").toLowerCase() !== expected.toLowerCase()) throw new KoraError(`Update ${algorithm} checksum did not match`, 0);
        const temp = `${path}.kora-new`;
        const backup = `${path}.kora-old`;
        writeFileSync(temp, bytes);
        const had = existsSync(path);
        try {
            if (had) chmodSync(temp, statSync(path).mode);
            if (had) renameSync(path, backup);
            renameSync(temp, path);
        } catch (error) {
            if (existsSync(temp)) unlinkSync(temp);
            if (had && !existsSync(path) && existsSync(backup)) renameSync(backup, path);
            throw error instanceof KoraError ? error : new KoraError(`Applying the update failed: ${String(error)}`, 0);
        }
        try {
            if (had) unlinkSync(backup);
        } catch {
            return { updated: true, version: info.version, path };
        }
        return { updated: true, version: info.version, path };
    }

    async fields(): Promise<CustomerFields> {
        const data = await this.call<CustomerFields>("GET", "/fields");
        return { name_format: data.name_format, notes: data.notes, total: data.total, fields: data.fields };
    }

    async merge(customer: number | string, duplicate: number | string): Promise<Customer> {
        return (await this.call<{ customer: Customer }>("POST", `/customers/${encodeURIComponent(String(customer))}/merge`, { customer_id: duplicate })).customer;
    }
}
