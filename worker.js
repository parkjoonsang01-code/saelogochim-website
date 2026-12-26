import { onRequestPost } from './functions/api/admin.js';
import { handleConsultation } from './functions/api/consultation.js';
export { ConsultationGate } from './functions/api/consultation.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/consultation' || url.pathname === '/api/consultation/verify') {
      return handleConsultation(request, env);
    }
    if (url.pathname === '/api/admin' && request.method === 'POST') {
      return onRequestPost({ request, env });
    }
    return env.ASSETS.fetch(request);
  }
};
