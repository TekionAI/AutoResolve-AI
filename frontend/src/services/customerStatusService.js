import axios from 'axios';
import api from './api';

// #53: the public page uses its own client: no login token is sent, and a
// 401 must not bounce a customer to the staff login page.
const publicApi = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api'
});

export const customerStatusService = {
  // Public: what the customer sees at /status/:token
  getPublic: (token) => publicApi.get(`/public/status/${encodeURIComponent(token)}`),
  // Public (#144): the customer's yes / no to the loaner car
  answerLoaner: (token, accept) =>
    publicApi.post(`/public/status/${encodeURIComponent(token)}/loaner`, { accept }),
  // Staff: get (or create) the link for a repair order
  getLink: (repairOrderId, regenerate = false) =>
    api.post(`/repair-orders/${repairOrderId}/status-link`, regenerate ? { regenerate: true } : {})
};
