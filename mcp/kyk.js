'use strict';

// Thin client for the KYK.it REST API (https://kyk.it/api/v1).
// Dependency-free: uses the global fetch available in Node 18+.

const DEFAULT_BASE_URL = 'https://www.kyk.it/api/v1';
// kyk.it redirects to www.kyk.it with a 301, which turns a POST into a GET when
// followed, so the canonical host is used directly.
const USER_AGENT = 'kyk-links-mcp/1.0 (+https://kyk.it)';

class KykError extends Error {
    constructor(message, status, body) {
        super(message);
        this.name = 'KykError';
        this.status = status;
        this.body = body;
    }
}

class KykClient {
    constructor({ token, baseUrl } = {}) {
        this.token = token || '';
        this.baseUrl = (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    }

    get hasToken() {
        return Boolean(this.token);
    }

    /** Site origin, e.g. https://kyk.it, derived from the API base URL. */
    get siteOrigin() {
        try {
            return new URL(this.baseUrl).origin;
        } catch {
            return 'https://kyk.it';
        }
    }

    async request(method, path, { query, body } = {}) {
        const url = new URL(this.baseUrl + path);
        for (const [key, value] of Object.entries(query || {})) {
            if (value !== undefined && value !== null && value !== '') {
                url.searchParams.set(key, String(value));
            }
        }

        const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
        if (this.token) headers.Authorization = `Bearer ${this.token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';

        let res;
        try {
            res = await fetch(url, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
            });
        } catch (err) {
            throw new KykError(`Cannot reach ${url.host}: ${err.message}`, 0, null);
        }

        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            // Non-JSON response (HTML error page from the host, for instance).
        }

        if (!res.ok || (json && json.success === false)) {
            const message =
                (json && (json.message || json.error)) ||
                (text ? text.slice(0, 300) : `HTTP ${res.status}`);
            throw new KykError(message, res.status, json);
        }
        return json;
    }

    createLink({ url, customCode, title }) {
        const body = { url };
        if (customCode) body.custom_code = customCode;
        if (title) body.title = title;
        return this.request('POST', '/links', { body });
    }

    listLinks({ page, limit, search } = {}) {
        return this.request('GET', '/links', { query: { page, limit, search } });
    }

    getLink(id) {
        return this.request('GET', `/links/${encodeURIComponent(id)}`);
    }

    updateLink(id, { title, description, originalUrl } = {}) {
        const body = {};
        if (title !== undefined) body.title = title;
        if (description !== undefined) body.description = description;
        if (originalUrl !== undefined) body.original_url = originalUrl;
        return this.request('PUT', `/links/${encodeURIComponent(id)}`, { body });
    }

    deleteLink(id) {
        return this.request('DELETE', `/links/${encodeURIComponent(id)}`);
    }

    getAnalytics(id, days) {
        return this.request('GET', `/links/${encodeURIComponent(id)}/analytics`, {
            query: { days },
        });
    }

    getProfile() {
        return this.request('GET', '/profile');
    }
}

module.exports = { KykClient, KykError, DEFAULT_BASE_URL };
