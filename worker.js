// Worker de la app web: sirve los archivos estáticos y reenvía /s/* al backend.
// /s/:slug es el enlace para compartir (WhatsApp e Instagram leen ahí logo y nombre; luego redirige a /:slug/book).
// Así el enlace sale como app.nexiacitas.com/s/mi-negocio y no como api.nexiacitas.com/s/mi-negocio.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/s/')) {
      return fetch(new Request(new URL(url.pathname + url.search, env.API_ORIGIN), request));
    }
    return env.ASSETS.fetch(request);
  },
};
