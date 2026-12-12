export function assetResponse(request, content) {
  if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
  if (typeof content !== "string") return new Response("Not found", { status: 404 });
  const path = new URL(request.url).pathname;
  const types = { css: "text/css", js: "text/javascript", svg: "image/svg+xml", log: "text/plain" };
  const type = types[path.split(".").pop()] ?? "text/html";
  return new Response(request.method === "HEAD" ? null : content, {
    headers: {
      "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'",
    },
  });
}
