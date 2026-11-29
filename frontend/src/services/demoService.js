import api from './api';

// #33: Simulate stall demo button (demo store Managers, DEMO_MODE only)
export const demoService = {
  getStatus: () => api.get('/demo/status'),
  simulateStall: ({ reset = true } = {}) =>
    api.post('/demo/simulate-stall', { reset })
};
