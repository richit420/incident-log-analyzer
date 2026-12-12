import { api } from "./http.mjs";
import { assetResponse } from "./static.mjs";

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) return api(request, env);
    return assetResponse(request, BUILD_ASSETS[path === "/" ? "/index.html" : path]);
  },
};
