const chartDefaults = {
  responsive: true,
  maintainAspectRatio: true,
  plugins: {
    legend: { display: true, labels: { color: '#9ca3af', padding: 15, font: { size: 12 } } },
    tooltip: { mode: 'index', intersect: false }
  },
  scales: {
    x: { grid: { color: '#1f2937' }, ticks: { color: '#9ca3af', font: { size: 11 } } },
    y: { grid: { color: '#1f2937' }, ticks: { color: '#9ca3af', font: { size: 11 } }, beginAtZero: true }
  }
};

function createTimelineChart(ctx, data) {
  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: data.map(d => {
        const date = new Date(d.date + 'T00:00:00');
        return date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
      }),
      datasets: [
        {
          label: 'Sent',
          data: data.map(d => d.sent),
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.1)',
          tension: 0.3,
          fill: true
        },
        {
          label: 'Replies',
          data: data.map(d => d.replied),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          tension: 0.3,
          fill: true
        },
        {
          label: 'Bounces',
          data: data.map(d => d.bounced),
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239, 68, 68, 0.1)',
          tension: 0.3,
          fill: true
        }
      ]
    },
    options: { ...chartDefaults }
  });
}

function createPlatformChart(ctx, platforms) {
  const labels = Object.keys(platforms);
  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: ['Emails Sent', 'Replies', 'Bounces'],
      datasets: labels.map((name, i) => ({
        label: name.charAt(0).toUpperCase() + name.slice(1),
        data: [platforms[name].total_sent, platforms[name].total_replied, platforms[name].total_bounced],
        backgroundColor: i === 0 ? '#10b981' : '#3b82f6'
      }))
    },
    options: { ...chartDefaults }
  });
}

function createSentimentChart(ctx, summary) {
  const labels = ['Positive', 'Negative', 'Neutral', 'Unknown'];
  const colors = ['#10b981', '#ef4444', '#f59e0b', '#6b7280'];
  const values = [
    summary.positive || 0,
    summary.negative || 0,
    summary.neutral || 0,
    summary.unknown || 0
  ];

  return new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: colors, borderWidth: 0 }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { position: 'bottom', labels: { color: '#9ca3af', padding: 15 } }
      }
    }
  });
}

function createStepChart(ctx, steps) {
  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: steps.map(s => `Step ${s.step_number}`),
      datasets: [
        {
          label: 'Sent',
          data: steps.map(s => s.sent),
          backgroundColor: '#3b82f6'
        },
        {
          label: 'Replied',
          data: steps.map(s => s.replied),
          backgroundColor: '#10b981'
        }
      ]
    },
    options: { ...chartDefaults }
  });
}
