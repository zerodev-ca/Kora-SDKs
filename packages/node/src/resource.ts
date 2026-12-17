import type { ListQuery, Page } from "./types.js";

export interface Transport {
    call<T>(method: string, path: string, body?: unknown): Promise<T>;
}

export function query(values: ListQuery): string {
    const search = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();
    return search.length > 0 ? `?${search}` : "";
}

export class Listing<T> {
    protected transport: Transport;
    protected path: string;
    protected rows: string;

    constructor(transport: Transport, path: string, rows: string) {
        this.transport = transport;
        this.path = path;
        this.rows = rows;
    }

    async list(filters: ListQuery = {}): Promise<Page<T>> {
        const data = await this.transport.call<Record<string, unknown>>("GET", `/${this.path}${query(filters)}`);
        return { total: data.total as number, rows: data[this.rows] as T[] };
    }
}

export class Resource<T, I> extends Listing<T> {
    private single: string;

    constructor(transport: Transport, path: string, rows: string, single: string) {
        super(transport, path, rows);
        this.single = single;
    }

    protected item(id: number | string): string {
        return `/${this.path}/${encodeURIComponent(String(id))}`;
    }

    get(id: number | string): Promise<T> {
        return this.transport.call<T>("GET", this.item(id));
    }

    async create(input: I): Promise<T> {
        return (await this.transport.call<Record<string, T>>("POST", `/${this.path}`, input))[this.single];
    }

    async update(id: number | string, input: Partial<I>): Promise<T> {
        return (await this.transport.call<Record<string, T>>("PATCH", this.item(id), input))[this.single];
    }

    async delete(id: number | string, force = false): Promise<void> {
        await this.transport.call("DELETE", force ? `${this.item(id)}?force=true` : this.item(id));
    }
}
