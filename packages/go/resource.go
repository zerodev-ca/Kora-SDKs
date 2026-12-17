package kora

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

type Listing struct {
	client *Client
	path   string
	rows   string
}

func (l *Listing) List(ctx context.Context, query map[string]string) (*Page, error) {
	values := url.Values{}
	for key, value := range query {
		values.Set(key, value)
	}
	return l.client.page(ctx, "/"+l.path+"?"+values.Encode(), l.rows)
}

type Resource struct {
	Listing
	single string
}

func (r *Resource) item(id string) string {
	return "/" + r.path + "/" + url.PathEscape(id)
}

func (r *Resource) Get(ctx context.Context, id string) (map[string]any, error) {
	var result map[string]any
	err := r.client.call(ctx, http.MethodGet, r.item(id), nil, &result)
	return result, err
}

func (r *Resource) one(ctx context.Context, method string, path string, fields map[string]any) (map[string]any, error) {
	return r.client.pick(ctx, method, path, fields, r.single)
}

func (r *Resource) Create(ctx context.Context, fields map[string]any) (map[string]any, error) {
	return r.one(ctx, http.MethodPost, "/"+r.path, fields)
}

func (r *Resource) Update(ctx context.Context, id string, fields map[string]any) (map[string]any, error) {
	return r.one(ctx, http.MethodPatch, r.item(id), fields)
}

func (r *Resource) Delete(ctx context.Context, id string, force bool) error {
	path := r.item(id)
	if force {
		path += "?force=true"
	}
	return r.client.call(ctx, http.MethodDelete, path, nil, nil)
}

type Rules struct {
	Resource
}

func (r *Rules) Exclude(ctx context.Context, kind string) (map[string]any, error) {
	var result map[string]any
	err := r.client.call(ctx, http.MethodPost, "/rules/me", map[string]any{"type": kind}, &result)
	return result, err
}

type Whitelists struct {
	Resource
}

func (w *Whitelists) Entries(ctx context.Context, license string) (*Page, error) {
	return w.client.page(ctx, "/licenses/whitelists?"+url.Values{"license_id": {license}}.Encode(), "whitelists")
}

func (w *Whitelists) Add(ctx context.Context, license string, group string, value string) (map[string]any, error) {
	return w.client.pick(ctx, http.MethodPost, "/licenses/whitelists", map[string]any{"license_id": license, "group": group, "value": value}, "entry")
}

func (w *Whitelists) Remove(ctx context.Context, entry string) error {
	return w.client.call(ctx, http.MethodDelete, "/licenses/whitelists/"+url.PathEscape(entry), nil, nil)
}

func (w *Whitelists) Reset(ctx context.Context, license string, group string) error {
	body := map[string]any{"license_id": license}
	if group != "" {
		body["group"] = group
	}
	return w.client.call(ctx, http.MethodPost, "/licenses/whitelists/reset", body, nil)
}

func (w *Whitelists) Attach(ctx context.Context, product string, group string) (map[string]any, error) {
	return w.client.pick(ctx, http.MethodPost, "/whitelists/attach", map[string]any{"product_id": product, "group": group}, "product")
}

func (w *Whitelists) Detach(ctx context.Context, product string, group string) (map[string]any, error) {
	return w.client.pick(ctx, http.MethodPost, "/whitelists/detach", map[string]any{"product_id": product, "group": group}, "product")
}

func (c *Client) page(ctx context.Context, path string, rows string) (*Page, error) {
	var data map[string]json.RawMessage
	if err := c.call(ctx, http.MethodGet, path, nil, &data); err != nil {
		return nil, err
	}
	page := &Page{}
	if err := json.Unmarshal(data["total"], &page.Total); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data[rows], &page.Rows); err != nil {
		return nil, err
	}
	return page, nil
}

func (c *Client) pick(ctx context.Context, method string, path string, body map[string]any, key string) (map[string]any, error) {
	var data map[string]json.RawMessage
	if err := c.call(ctx, method, path, body, &data); err != nil {
		return nil, err
	}
	var result map[string]any
	err := json.Unmarshal(data[key], &result)
	return result, err
}
