import api from './api';

export const transferService = {
  getAll: (params = {}) => api.get('/transfers', { params }),
  receive: (id) => api.put(`/transfers/${id}/receive`)
};
