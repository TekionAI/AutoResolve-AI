
import api from './api';

// #46: reasons a manager can give for rejecting a plan (same list as the backend)
export const REJECTION_REASONS = [
  'Too slow',
  'Too expensive',
  'Supplier unreliable',
  'Prefer another source',
  'Other'
];

export const recommendationService = {
  getRecommendations: () => api.get('/recommendations'),

  generateSourcingRecs: (roId) =>
    api.post(`/recommendations/generate/${roId}`),

  approveRecommendation: (id, status = 'Approved') =>
    api.put(`/approvals/${id}/review`, { status }),

  // #46: the agent learns from why a plan was turned down
  rejectRecommendation: (id, reason, note = '') =>
    api.put(`/approvals/${id}/review`, { status: 'Rejected', reason, note }),

  // #46: what the agent has learned from deliveries and decisions
  getLearning: () => api.get('/recommendations/learning'),

  // #57: what plans are optimised for; #58: simulated AI outage (demo)
  getSettings: () => api.get('/recommendations/settings'),
  setPriority: (priority) => api.put('/recommendations/priority', { priority }),
  setAiOutage: (on, minutes = 10) => api.post('/recommendations/ai-outage', { on, minutes }),

  applyRecommendation: (id) =>
    api.put(`/apply-recommendations/${id}/apply`),
};
