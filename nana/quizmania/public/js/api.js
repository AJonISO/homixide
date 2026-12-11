// API client: JSON requests with the CSRF header, consistent error objects and upload progress.

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const listeners = new Set();
export function onUnauthorized(fn) { listeners.add(fn); }

async function request(method, path, body, { signal } = {}) {
  const headers = { 'X-Requested-With': 'quizmania' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch('/api/v1' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', 'Cannot reach QuizMania. Check your internet connection and try again.');
  }
  let payload = null;
  const text = await res.text();
  if (text) { try { payload = JSON.parse(text); } catch { payload = null; } }
  if (!res.ok) {
    const err = payload?.error || {};
    const e = new ApiError(res.status, err.code || 'http_' + res.status, err.message || `Request failed (${res.status}).`, err.details);
    if (res.status === 401 && !path.startsWith('/auth/login')) listeners.forEach(fn => fn(e));
    throw e;
  }
  return payload ? payload.data : null;
}

export const api = {
  get: (p, o) => request('GET', p, undefined, o),
  post: (p, b = {}, o) => request('POST', p, b, o),
  put: (p, b = {}, o) => request('PUT', p, b, o),
  patch: (p, b = {}, o) => request('PATCH', p, b, o),
  del: (p, o) => request('DELETE', p, undefined, o),
};

// Uploads a File as the raw request body, reporting progress (0..1).
export function upload(path, file, { headers = {}, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', '/api/v1' + path);
    xhr.setRequestHeader('X-Requested-With', 'quizmania');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, 'network', 'The upload was interrupted. Check your connection and try again.'));
    xhr.onload = () => {
      let payload = null; try { payload = JSON.parse(xhr.responseText); } catch { payload = null; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(payload?.data);
      else reject(new ApiError(xhr.status, payload?.error?.code || 'upload_failed', payload?.error?.message || `Upload failed (${xhr.status}).`, payload?.error?.details));
    };
    xhr.send(file);
  });
}
