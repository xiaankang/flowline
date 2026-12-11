/** Add only the server's bounded opaque identifier, never a response body or URL. */
export function withRequestId(error, response, body) {
  const header = response?.headers?.get?.('X-Request-Id');
  const candidate = header ?? body?.error?.requestId;
  if (typeof candidate !== 'string' || !/^[a-f0-9]{32}$/.test(candidate)) return error;
  if (!error.requestId) { error.requestId = candidate; error.message += `（请求编号：${candidate}）`; }
  return error;
}
