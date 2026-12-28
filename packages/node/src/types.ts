export interface ClientOptions {
    url: string;
    apiKey?: string;
    product?: string;
    publicKey?: string;
    timeoutMs?: number;
    device?: boolean;
    folder?: string;
}

export interface Product {
    id: number;
    name: string;
    description: string;
    version: string;
    min_version: string;
    offline: boolean;
    price: number;
    currency: string;
    duration: number;
    duration_unit: "days" | "weeks" | "months" | "years";
    active: boolean;
    created_at: string;
    updated_at: string;
}

export type FieldValue = string | number | boolean | string[] | null;

export interface Customer {
    id: number;
    name: string;
    email: string | null;
    discord_id: string | null;
    fields: Record<string, FieldValue>;
    blocked: boolean;
    notes: string;
    license_count: number;
    last_validated_at: string | null;
    created_at: string;
    updated_at: string;
}

export interface CustomerField {
    key: string;
    label: string;
    type: "string" | "text" | "number" | "select" | "boolean" | "date" | "link" | "email" | "phone" | "country" | "tags";
    options: string[];
    required: boolean;
    column: boolean;
}

export interface CustomerFields {
    name_format: "full" | "username";
    notes: boolean;
    total: number;
    fields: CustomerField[];
}

export interface Status {
    value: string;
    label: string;
    valid: boolean;
    message: string;
}

export interface Addon {
    id: number;
    product_id: number;
    code: string;
    name: string;
    price: number;
    currency: string;
    created_at: string;
}

export interface Policy {
    id: number;
    product_id: number;
    product_name: string | null;
    name: string;
    type: "subscription" | "perpetual";
    max_machines: number;
    duration: number;
    duration_unit: Product["duration_unit"];
    addons: number[];
    licenses: number;
    created_at: string;
}

export interface Rule {
    id: number;
    type: "ip" | "device" | "country";
    mode: "block" | "exclude";
    value: string;
    product_id: number | null;
    product_name: string | null;
    note: string;
    hits: number;
    created_at: string;
}

export interface ValidationLog {
    id: number;
    license_id: number | null;
    product_id: number | null;
    product_name: string | null;
    key: string;
    code: string;
    valid: boolean;
    ip: string;
    country: string | null;
    hwid: string | null;
    version: string | null;
    excluded: boolean;
    created_at: string;
}

export interface WhitelistGroup {
    id: number;
    name: string;
    type: "ip" | "device" | "header" | "body";
    source: "kora" | "product";
    key: string;
    limit: number;
    description: string;
    created_at: string;
}

export interface WhitelistEntry {
    id: number;
    license_id: number;
    group_id: number;
    group: string;
    value: string;
    created_at: string;
}

export interface License {
    id: number;
    key: string;
    status: string;
    product_id: number;
    customer_id: number;
    policy_id: number | null;
    product_name: string | null;
    policy_name: string | null;
    customer_name: string | null;
    product: Pick<Product, "id" | "name" | "version" | "active"> | null;
    policy: Pick<Policy, "id" | "name" | "type"> | null;
    customer: Pick<Customer, "id" | "name" | "email" | "discord_id"> | null;
    addons: number[];
    addon_names: string[];
    max_machines: number;
    leaked: boolean;
    expires_at: string | null;
    last_validated_at: string | null;
    created_at: string;
    updated_at: string;
}

export interface ProductInput {
    name: string;
    description?: string;
    version?: string;
    min_version?: string;
    offline?: boolean;
    price?: number;
    currency?: string;
    duration?: number;
    duration_unit?: Product["duration_unit"];
    active?: boolean;
}

export interface CustomerInput {
    name: string;
    email?: string | null;
    discord_id?: string | null;
    fields?: Record<string, FieldValue>;
    blocked?: boolean;
    notes?: string;
}

export interface AddonInput {
    product_id: number | string;
    code?: string;
    name: string;
    price?: number;
    currency?: string;
}

export interface PolicyInput {
    product_id: number | string;
    name: string;
    type?: Policy["type"];
    max_machines?: number;
    duration?: number;
    duration_unit?: Product["duration_unit"];
    addons?: number[];
}

export interface RuleInput {
    type: Rule["type"];
    mode?: Rule["mode"];
    value: string;
    product_id?: number | string | null;
    note?: string;
}

export interface WhitelistGroupInput {
    name: string;
    type: WhitelistGroup["type"];
    source?: WhitelistGroup["source"];
    key?: string;
    limit?: number;
    description?: string;
}

export interface LicenseInput {
    product_id: number | string;
    customer_id: number | string;
    policy_id?: number | string | null;
    key?: string;
    status?: string;
    addons?: number[];
    max_machines?: number | null;
    expires_at?: string | null;
    leaked?: boolean;
}

export interface ListQuery {
    search?: string;
    limit?: number;
    offset?: number;
    [filter: string]: string | number | boolean | undefined;
}

export interface Page<T> {
    total: number;
    rows: T[];
}

export interface ValidatedLicense {
    key: string;
    status: string;
    channel: string;
    product: Pick<Product, "id" | "name" | "version" | "min_version" | "active">;
    policy: Pick<Policy, "id" | "name" | "type"> | null;
    customer: Pick<Customer, "id" | "name" | "email" | "discord_id" | "blocked"> | null;
    addons: Pick<Addon, "id" | "code" | "name" | "price" | "currency">[];
    expires_at: string | null;
    whitelists: Record<string, string[]>;
}

export interface ValidationResponse {
    valid: boolean;
    code: string;
    message: string;
    license: ValidatedLicense | null;
    timestamp: number;
    nonce?: string;
}

export interface DeactivationResponse {
    success: boolean;
    code: "deactivated" | "not_activated" | "not_found" | "invalid_request" | "unauthorized";
    message: string;
    removed: number;
    timestamp: number;
    nonce?: string;
}

export interface UpdateInfo {
    version: string;
    download: string;
    sha256?: string;
    md5?: string;
    size?: number;
    notes?: string;
}

export interface UpdateOptions {
    product?: string;
    channel?: string;
    current?: string;
    info?: UpdateInfo;
}

export interface UpdateResult {
    updated: boolean;
    version: string;
    path: string;
}

export interface ForwardResponse<T = unknown> {
    ok: boolean;
    id: string;
    status: number;
    body: T;
    timestamp: number;
}

export interface OfflineLicense {
    key: string;
    license_id: number;
    status: string;
    product: Pick<Product, "id" | "name">;
    customer: Pick<Customer, "id" | "name" | "email"> | null;
    addons: string[];
    addon_codes: string[];
    whitelists: Record<string, string[]>;
    expires_at: string | null;
    issued_at: string;
    refresh_after: string;
}
