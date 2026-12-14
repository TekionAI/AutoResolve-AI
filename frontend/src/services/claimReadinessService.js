import api from './api';

// #84: Claim Readiness. Check a warranty claim before it is filed.
export const claimReadinessService = {
  getRuleOptions: () => api.get('/claim-readiness/rules'),
  check: (claim) => api.post('/claim-readiness/check', claim)
};
