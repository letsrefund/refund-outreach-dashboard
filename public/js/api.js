async function fetchApi(endpoint, params = {}) {
  const url = new URL(endpoint, window.location.origin);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json();
}

const api = {
  getOverview: (start, end, source) =>
    fetchApi('/api/metrics/overview', { start, end, source }),
  getDaily: (start, end, source) =>
    fetchApi('/api/metrics/daily', { start, end, source }),
  getCampaigns: (start, end, sort, order, source) =>
    fetchApi('/api/campaigns', { start, end, sort, order, source }),
  getCampaignDetail: (id, start, end) =>
    fetchApi(`/api/campaigns/${id}`, { start, end }),
  getRanking: (start, end, limit) =>
    fetchApi('/api/campaigns/ranking', { start, end, limit }),
  getReplies: (start, end, sentiment) =>
    fetchApi('/api/replies', { start, end, sentiment }),
  getBounceDomains: (start, end) =>
    fetchApi('/api/bounces/domains', { start, end }),
  getAbTests: (start, end) =>
    fetchApi('/api/ab-tests', { start, end })
};
