package kora

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/md5"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

func secure(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil {
		return &Error{Message: fmt.Sprintf("Kora url is not a valid URL: %s", raw)}
	}
	host := parsed.Hostname()
	if parsed.Scheme == "https" {
		return nil
	}
	if parsed.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1") {
		return nil
	}
	return &Error{Message: fmt.Sprintf("Kora url must use https (http is allowed only for localhost): %s", raw)}
}

type Options struct {
	URL       string
	APIKey    string
	Product   string
	PublicKey string
	Timeout   time.Duration
	Device    bool
	Folder    string
}

type Client struct {
	options     Options
	base        string
	http        *http.Client
	Licenses    *Resource
	Products    *Resource
	Customers   *Resource
	Addons      *Resource
	Policies    *Resource
	Rules       *Rules
	Whitelists  *Whitelists
	Validations *Listing
	Statuses    *Listing
}

type Error struct {
	Message string
	Status  int
}

func (e *Error) Error() string {
	return e.Message
}

func New(options Options) *Client {
	timeout := options.Timeout
	if timeout == 0 {
		timeout = 15 * time.Second
	}
	client := &Client{
		options: options,
		base:    strings.TrimSuffix(strings.TrimRight(options.URL, "/"), "/api/v1"),
		http:    &http.Client{Timeout: timeout},
	}
	client.Licenses = client.resource("licenses", "licenses", "license")
	client.Products = client.resource("products", "products", "product")
	client.Customers = client.resource("customers", "customers", "customer")
	client.Addons = client.resource("addons", "addons", "addon")
	client.Policies = client.resource("policies", "policies", "policy")
	client.Rules = &Rules{Resource: *client.resource("rules", "rules", "rule")}
	client.Whitelists = &Whitelists{Resource: *client.resource("whitelists/groups", "groups", "group")}
	client.Validations = &Listing{client: client, path: "validations", rows: "validations"}
	client.Statuses = &Listing{client: client, path: "statuses", rows: "statuses"}
	return client
}

func (c *Client) resource(path string, rows string, single string) *Resource {
	return &Resource{Listing: Listing{client: c, path: path, rows: rows}, single: single}
}

type reply struct {
	status    int
	body      []byte
	signature string
}

func (c *Client) send(ctx context.Context, method string, path string, body any) (*reply, error) {
	if err := secure(c.options.URL); err != nil {
		return nil, err
	}
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.base+"/api/v1"+path, reader)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	if c.options.APIKey != "" {
		request.Header.Set("Authorization", "Bearer "+c.options.APIKey)
	}
	response, err := c.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	return &reply{status: response.StatusCode, body: data, signature: response.Header.Get("x-kora-signature")}, nil
}

func (c *Client) fail(r *reply) error {
	var data struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(r.body, &data) == nil && data.Error != "" {
		return &Error{Message: data.Error, Status: r.status}
	}
	return &Error{Message: fmt.Sprintf("Kora answered with status %d", r.status), Status: r.status}
}

func (c *Client) call(ctx context.Context, method string, path string, body any, out any) error {
	r, err := c.send(ctx, method, path, body)
	if err != nil {
		return err
	}
	if r.status >= 400 {
		return c.fail(r)
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(r.body, out)
}

func (c *Client) key() (ed25519.PublicKey, error) {
	block, _ := pem.Decode([]byte(c.options.PublicKey))
	if block == nil {
		return nil, errors.New("public key is not PEM")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("public key is not Ed25519")
	}
	return key, nil
}

func (c *Client) verify(r *reply) error {
	if c.options.PublicKey == "" {
		return nil
	}
	key, err := c.key()
	if err != nil {
		return err
	}
	signature, err := base64.StdEncoding.DecodeString(r.signature)
	if err != nil || !ed25519.Verify(key, r.body, signature) {
		return &Error{Message: "Response signature verification failed", Status: r.status}
	}
	return nil
}

func (c *Client) check(ctx context.Context, path string, body map[string]any, out any) error {
	if c.options.PublicKey == "" {
		return &Error{Message: "A PublicKey is required to verify Kora responses"}
	}
	nonce, err := random()
	if err != nil {
		return err
	}
	body["nonce"] = nonce
	if _, set := body["hwid"]; !set && c.options.Device {
		id, err := c.DeviceID()
		if err != nil {
			return err
		}
		body["hwid"] = id
	}
	r, err := c.send(ctx, http.MethodPost, path, body)
	if err != nil {
		return err
	}
	if r.status == http.StatusTooManyRequests || r.status >= 500 {
		return c.fail(r)
	}
	if err := c.verify(r); err != nil {
		return err
	}
	var answer struct {
		Nonce string  `json:"nonce"`
		Hwid  *string `json:"hwid"`
	}
	if err := json.Unmarshal(r.body, &answer); err != nil {
		return err
	}
	if c.options.PublicKey != "" && answer.Nonce != nonce {
		return &Error{Message: "Response does not match this request. Kora may need an update", Status: r.status}
	}
	if c.options.PublicKey != "" && answer.Hwid != nil && body["hwid"] != *answer.Hwid {
		return &Error{Message: "Response was made for another device", Status: r.status}
	}
	return json.Unmarshal(r.body, out)
}

func (c *Client) body(key string, fields map[string]string) map[string]any {
	body := map[string]any{}
	for name, value := range fields {
		body[name] = value
	}
	body["license_key"] = key
	if _, set := fields["product_name"]; !set && c.options.Product != "" {
		body["product_name"] = c.options.Product
	}
	return body
}

func (c *Client) Validate(ctx context.Context, key string, fields map[string]string) (*ValidationResponse, error) {
	var result ValidationResponse
	if err := c.check(ctx, "/licenses/validate", c.body(key, fields), &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) Activate(ctx context.Context, key string, fields map[string]string) (*ValidationResponse, error) {
	var result ValidationResponse
	if err := c.check(ctx, "/licenses/activate", c.body(key, fields), &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) Deactivate(ctx context.Context, key string, fields map[string]string) (*DeactivationResponse, error) {
	var result DeactivationResponse
	body := c.body(key, fields)
	delete(body, "product_name")
	if err := c.check(ctx, "/licenses/deactivate", body, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) Forward(ctx context.Context, id string, data any) (*ForwardResponse, error) {
	if data == nil {
		data = map[string]any{}
	}
	r, err := c.send(ctx, http.MethodPost, "/forward/"+url.PathEscape(id), data)
	if err != nil {
		return nil, err
	}
	if c.options.PublicKey != "" && r.signature != "" {
		if err := c.verify(r); err != nil {
			return nil, err
		}
	}
	if r.status >= 400 {
		var detail struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(r.body, &detail) == nil && detail.Message != "" {
			return nil, &Error{Message: detail.Message, Status: r.status}
		}
		return nil, c.fail(r)
	}
	var result ForwardResponse
	if err := json.Unmarshal(r.body, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) File(ctx context.Context, id string) (string, error) {
	r, err := c.send(ctx, http.MethodGet, "/licenses/"+url.PathEscape(id)+"/file", nil)
	if err != nil {
		return "", err
	}
	if r.status >= 400 {
		return "", c.fail(r)
	}
	return strings.TrimSpace(string(r.body)), nil
}

func (c *Client) Offline(file string) (*OfflineLicense, error) {
	if c.options.PublicKey == "" {
		return nil, errors.New("a PublicKey is required to read offline licenses")
	}
	parts := strings.Split(strings.TrimSpace(file), ".")
	if len(parts) != 2 {
		return nil, errors.New("offline license file is malformed")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, err
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, err
	}
	key, err := c.key()
	if err != nil {
		return nil, err
	}
	if !ed25519.Verify(key, payload, signature) {
		return nil, errors.New("offline license signature verification failed")
	}
	var license OfflineLicense
	if err := json.Unmarshal(payload, &license); err != nil {
		return nil, err
	}
	if license.RefreshAfter.Before(time.Now()) {
		return nil, errors.New("offline license needs a refresh")
	}
	if license.ExpiresAt != nil && license.ExpiresAt.Before(time.Now()) {
		return nil, errors.New("offline license expired")
	}
	return &license, nil
}

func (c *Client) Latest(ctx context.Context, product string, channel string) (*UpdateInfo, error) {
	name := product
	if name == "" {
		name = c.options.Product
	}
	values := url.Values{}
	if name != "" {
		values.Set("product_name", name)
	}
	if channel != "" {
		values.Set("channel", channel)
	}
	path := "/downloads/latest"
	if encoded := values.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var info UpdateInfo
	if err := c.call(ctx, http.MethodGet, path, nil, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

func (c *Client) Update(ctx context.Context, path string, current string, info *UpdateInfo, channel string) (*UpdateResult, error) {
	meta := info
	if meta == nil {
		fetched, err := c.Latest(ctx, "", channel)
		if err != nil {
			return nil, err
		}
		meta = fetched
	}
	if current != "" && current == meta.Version {
		return &UpdateResult{Updated: false, Version: meta.Version, Path: path}, nil
	}
	if err := secure(meta.Download); err != nil {
		return nil, err
	}
	var algorithm, expected string
	switch {
	case meta.Sha256 != "":
		algorithm, expected = "sha256", meta.Sha256
	case meta.Md5 != "":
		algorithm, expected = "md5", meta.Md5
	default:
		return nil, &Error{Message: "Update metadata has no checksum to verify"}
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, meta.Download, nil)
	if err != nil {
		return nil, err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode >= 400 {
		return nil, &Error{Message: fmt.Sprintf("Downloading the update failed with status %d", response.StatusCode), Status: response.StatusCode}
	}
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	var sum string
	if algorithm == "sha256" {
		digest := sha256.Sum256(data)
		sum = hex.EncodeToString(digest[:])
	} else {
		digest := md5.Sum(data)
		sum = hex.EncodeToString(digest[:])
	}
	if !strings.EqualFold(sum, expected) {
		return nil, &Error{Message: fmt.Sprintf("Update %s checksum did not match", algorithm)}
	}
	temp := path + ".kora-new"
	backup := path + ".kora-old"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return nil, err
	}
	existing, statErr := os.Stat(path)
	had := statErr == nil
	if had {
		if err := os.Chmod(temp, existing.Mode().Perm()); err != nil {
			os.Remove(temp)
			return nil, err
		}
		if err := os.Rename(path, backup); err != nil {
			os.Remove(temp)
			return nil, err
		}
	}
	if err := os.Rename(temp, path); err != nil {
		os.Remove(temp)
		if had {
			os.Rename(backup, path)
		}
		return nil, err
	}
	if had {
		os.Remove(backup)
	}
	return &UpdateResult{Updated: true, Version: meta.Version, Path: path}, nil
}

func (c *Client) Fields(ctx context.Context) (*CustomerFields, error) {
	var result CustomerFields
	if err := c.call(ctx, http.MethodGet, "/fields", nil, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) Merge(ctx context.Context, customer string, duplicate string) (map[string]any, error) {
	var result struct {
		Customer map[string]any `json:"customer"`
	}
	if err := c.call(ctx, http.MethodPost, "/customers/"+url.PathEscape(customer)+"/merge", map[string]any{"customer_id": duplicate}, &result); err != nil {
		return nil, err
	}
	return result.Customer, nil
}
