import axios from 'axios';

const baseURL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

const api = axios.create({
  baseURL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json'
  }
});

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('blanketrun_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const serverMsg = error.response?.data?.error?.message;
    const message = serverMsg || error.message || 'Network request failed';
    const enriched = new Error(message);
    enriched.status = error.response?.status;
    enriched.code = error.response?.data?.error?.code;
    enriched.details = error.response?.data?.error?.details;
    return Promise.reject(enriched);
  }
);

export const apiService = {
  // Public
  health: () => api.get('/health'),
  getPublicImpact: () => api.get('/public/impact'),
  getPlatformStatus: () => api.get('/platform/status'),

  // Auth
  login: (payload) => api.post('/auth/login', payload),
  demoLogin: (email) => api.post('/auth/demo-login', { email }),
  register: (payload) => api.post('/auth/register', payload),
  getMe: () => api.get('/users/me'),
  updateMe: (payload) => api.patch('/users/me', payload),
  changePassword: (payload) => api.post('/users/me/password', payload),

  // Users (Admin)
  listUsers: (params) => api.get('/users', { params }),
  getUserDetails: (id) => api.get(`/users/${id}`),
  updateUser: (id, payload) => api.patch(`/users/${id}`, payload),

  // Collection Points & Shelters
  listCollectionPoints: (params) => api.get('/collection-points', { params }),
  createCollectionPoint: (payload) => api.post('/collection-points', payload),
  updateCollectionPoint: (id, payload) => api.patch(`/collection-points/${id}`, payload),

  listShelters: (params) => api.get('/shelters', { params }),
  createShelter: (payload) => api.post('/shelters', payload),
  updateShelter: (id, payload) => api.patch(`/shelters/${id}`, payload),

  // Organization Detail-Change Requests
  listOrgChangeRequests: (params) => api.get('/organization-change-requests', { params }),
  createOrgChangeRequest: (payload) => api.post('/organization-change-requests', payload),
  reviewOrgChangeRequest: (id, payload) => api.post(`/organization-change-requests/${id}/review`, payload),

  // Donations & Inventory
  listDonations: (params) => api.get('/donations', { params }),
  createDonation: (payload) => api.post('/donations', payload),
  updateDonation: (id, payload) => api.patch(`/donations/${id}`, payload),
  getInventory: (params) => api.get('/inventory', { params }),

  // Bundles
  listBundles: (params) => api.get('/bundles', { params }),
  getBundle: (id) => api.get(`/bundles/${id}`),
  createBundle: (payload) => api.post('/bundles', payload),
  updateBundle: (id, payload) => api.patch(`/bundles/${id}`, payload),

  // Requirements
  listRequirements: (params) => api.get('/requirements', { params }),
  getRequirement: (id) => api.get(`/requirements/${id}`),
  createRequirement: (payload) => api.post('/requirements', payload),
  updateRequirement: (id, payload) => api.patch(`/requirements/${id}`, payload),
  cancelRequirement: (id, reason) => api.post(`/requirements/${id}/cancel`, { reason }),

  // Claims & Deliveries
  listOpportunities: (params) => api.get('/opportunities', { params }),
  createClaim: (payload, idempotencyKey) =>
    api.post('/claims', payload, {
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
    }),
  listClaims: (params) => api.get('/claims', { params }),
  getClaim: (id) => api.get(`/claims/${id}`),
  cancelClaim: (id, reason) => api.post(`/claims/${id}/cancel`, { reason }),

  confirmPickup: (id, payload) => api.post(`/pickups/${id}/confirm`, payload),
  confirmDelivery: (id, payload) => api.post(`/deliveries/${id}/confirm`, payload),
  listDeliveries: (params) => api.get('/deliveries', { params }),

  // Notifications & Activity
  listNotifications: () => api.get('/notifications'),
  markNotificationRead: (id) => api.patch(`/notifications/${id}/read`),
  listActivity: (params) => api.get('/activity', { params }),

  // Dashboards & Admin controls
  getAdminOverview: () => api.get('/admin/overview'),
  getAdminReports: (params) => api.get('/admin/reports', { params }),
  getDbHealth: () => api.get('/health/db'),
  updatePlatformStatus: (payload) => api.patch('/admin/platform-status', payload),
  resolveDiscrepancy: (payload) => api.post('/admin/discrepancies/resolve', payload),
  getCollectionPointDashboard: (params) => api.get('/dashboards/collection-point', { params }),
  getShelterDashboard: (params) => api.get('/dashboards/shelter', { params }),
  getVolunteerDashboard: () => api.get('/dashboards/volunteer')
};
