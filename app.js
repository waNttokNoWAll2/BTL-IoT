const API_BASE = '';
let currentView = 'dashboard';
let telemetryChart = null;
let currentDevices = [];
let wsClient = null;
let isTimeAxisVisible = true;
let chartFullTimestamps = [];

// phan trang va so luong
let sensorPageState = { 
  page: 1, 
  pageSize: 10, 
  sensorType: 'all',
  keyword: '', 
  sort: 'desc', 
  total: 0 
};
let historyPageState = {
  page: 1,
  pageSize: 10,
  filterValue: 'all',
  keyword: '',
  sort: 'desc',
  total: 0
};

// Thêm 3 dòng này để quản lý trạng thái chờ 850ms và đổi con trỏ chuột
const pendingDeviceToggles = new Set();
const DEVICE_SWITCH_DELAY_MS = 850;
const BLUE_SPINNER_CURSOR = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'><path d='M3 2 L3 21 L7.8 16.5 L11 23.5 L13.8 22.2 L10.6 15.2 L16.5 15.2 Z' fill='%23ffffff' stroke='%231e293b' stroke-width='1.5' stroke-linejoin='round'/><circle cx='22' cy='10' r='6' fill='none' stroke='%2393c5fd' stroke-width='2.5'/><path d='M22 4 A6 6 0 0 1 28 10' fill='none' stroke='%230284c7' stroke-width='2.5' stroke-linecap='round'><animateTransform attributeName='transform' type='rotate' from='0 22 10' to='360 22 10' dur='0.75s' repeatCount='indefinite'/></path></svg>") 3 2, progress`;

function setWaitingCursor(isWaiting) {
  document.body.style.cursor = isWaiting ? BLUE_SPINNER_CURSOR : '';
  document.querySelectorAll('.switch-container, .switch-slider, .switch-input').forEach(el => {
    el.style.cursor = isWaiting ? BLUE_SPINNER_CURSOR : 'pointer';
  });
}

// Thong bao cac tac vu vua thuc hien
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span>${type === 'success' ? '✅' : '⚠️'}</span>
    <span>${message}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Format date to "DD-MM-YYYY HH:mm:ss"
function formatSensorTime(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Format date to "DD-MM-YYYY HH:mm:ss"
function formatHistoryTime(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDateTime(dateStr) {
  return formatHistoryTime(dateStr);
}

// ======================= WEBSOCKET SETUP =======================
function setupWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}`;
  wsClient = new WebSocket(wsUrl);

  wsClient.onopen = () => {
    console.log('Connected to Backend WebSocket');
    updateConnectionBadge(true);
  };

  wsClient.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'TELEMETRY') {
        handleIncomingTelemetry(msg.data);
      } else if (msg.type === 'DEVICE_UPDATE') {
        handleIncomingDeviceUpdate(msg.data);
      }
    } catch (e) {
      console.error('Error parsing WS message:', e);
    }
  };

  wsClient.onclose = () => {
    updateConnectionBadge(false);
    setTimeout(setupWebSocket, 3000); // Reconnect
  };
}

function updateConnectionBadge(connected) {
  const badge = document.getElementById('status-badge');
  if (badge) {
    if (connected) {
      badge.className = 'mqtt-badge';
      badge.innerHTML = `<span class="mqtt-dot"></span> MQTT Online (ESP32 Live)`;
    } else {
      badge.className = 'mqtt-badge disconnected';
      badge.innerHTML = `<span class="mqtt-dot"></span> Mất kết nối MQTT`;
    }
  }
}

// ======================= ROUTING & NAVIGATION =======================
function navigateTo(viewName) {
  currentView = viewName;

  document.querySelectorAll('.nav-item').forEach(el => {
    if (el.dataset.view === viewName) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  });

  const mainView = document.getElementById('main-view');

  switch (viewName) {
    case 'dashboard':
      renderDashboard(mainView);
      break;
    case 'sensors':
      renderSensorTable(mainView);
      break;
    case 'history':
      renderActionHistoryTable(mainView);
      break;
    case 'profile':
      renderProfile(mainView);
      break;
  }
}

// Giao dien chinh
async function renderDashboard(container) {
  container.innerHTML = `
    <div class="content-header">
      <div>
        <h2 class="page-title">Dashboard</h2>
        <p class="page-subtitle">Giám sát thông số môi trường và điều khiển thiết bị tức thời</p>
      </div>
      <div id="status-badge" class="mqtt-badge">
        <!-- span class="mqtt-dot"></span> MQTT Online (ESP32 Live)-->
      </div>
    </div>

    <!-- Theo doi cam bien theo thoi gian thuc -->
    <div class="metric-cards-grid">
      <!-- Nhiet do -->
      <div class="metric-card">
        <div class="metric-info">
          <h4>Nhiệt độ phòng (DHT22)</h4>
          <div class="metric-value-row">
            <span class="metric-val val-temp" id="val-temp">-- °C</span>
            <span class="metric-status-tag" id="status-temp">Ổn định</span>
          </div>
        </div>
        <div class="metric-icon-wrap icon-temp">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z"/></svg>
        </div>
      </div>

      <!-- Do am -->
      <div class="metric-card">
        <div class="metric-info">
          <h4>Độ ẩm (DHT22)</h4>
          <div class="metric-value-row">
            <span class="metric-val val-hum" id="val-hum">-- %</span>
            <span class="metric-status-tag" id="status-hum">Ổn định</span>
          </div>
        </div>
        <div class="metric-icon-wrap icon-hum">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>
        </div>
      </div>

      <!-- Anh sang -->
      <div class="metric-card">
        <div class="metric-info">
          <h4>Cường độ ánh sáng (LDR)</h4>
          <div class="metric-value-row">
            <span class="metric-val val-light" id="val-light">-- lux</span>
            <span class="metric-status-tag" id="status-light">Tiêu chuẩn</span>
          </div>
        </div>
        <div class="metric-icon-wrap icon-light">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y1="12"/><line x1="21" y1="12" x2="23" y1="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
        </div>
      </div>
    </div>

    <!-- Main Grid: Chart + Device Switches -->
    <div class="dashboard-main-grid">
      <!-- Area Chart -->
      <div class="chart-card">
        <div class="card-header-row">
          <div class="card-title">Biểu đồ dữ liệu cảm biến</div>
          <div class="chart-legends">
            <div class="legend-item"><span class="legend-dot" style="background: #ef4444;"></span> <span style="color: #ef4444; font-weight: 700;">Nhiệt độ(°C)</span></div>
            <div class="legend-item"><span class="legend-dot" style="background: #0284c7;"></span> <span style="color: #0284c7; font-weight: 700;">Độ ẩm(%)</span></div>
            <div class="legend-item"><span class="legend-dot" style="background: #d97706;"></span> <span style="color: #d97706; font-weight: 700;">Ánh sáng(lux)</span></div>
            <button id="btn-toggle-time" class="btn btn-outline" style="padding: 4px 10px; font-size: 11px; margin-left: 8px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;" onclick="toggleTimeAxis()">
              <span id="time-toggle-text">Ẩn trục giờ</span>
            </button>
          </div>
        </div>
        <div class="chart-container">
          <canvas id="telemetryChart"></canvas>
        </div>
      </div>

      <!-- Devices Panel (Điều khiển riêng từng đèn & Bật/Tắt hết) -->
      <div class="devices-card">
        <div class="card-header-row">
          <div class="card-title">Bảng điều khiển thiết bị</div>
          <div style="display: flex; gap: 6px;">
            <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px; font-weight: 600; border-radius: 6px; cursor: pointer;" onclick="toggleAllDevices('ON')">Bật hết</button>
            <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px; font-weight: 600; border-radius: 6px; cursor: pointer;" onclick="toggleAllDevices('OFF')">Tắt hết</button>
          </div>
        </div>
        <div class="device-list" id="device-list-container">
          <div style="text-align: center; color: var(--text-muted); padding: 20px;">Đang tải danh sách thiết bị...</div>
        </div>
      </div>
    </div>
  `;

  initDashboardData();
}

async function initDashboardData() {
  try {
    // 1. Fetch Latest Value
    const latestRes = await fetch(`${API_BASE}/api/sensors/latest`);
    const latest = await latestRes.json();
    updateMetricCards(latest);

    // 2. Fetch History for Chart
    const histRes = await fetch(`${API_BASE}/api/sensors/history?limit=20`);
    const history = await histRes.json();
    initChart(history);

    // 3. Fetch Devices
    await loadDevices();
  } catch (err) {
    console.error('Error initializing dashboard data:', err);
  }
}

function updateMetricCards(data) {
  if (!data) return;
  const tempEl = document.getElementById('val-temp');
  const humEl = document.getElementById('val-hum');
  const lightEl = document.getElementById('val-light');

  const statusTemp = document.getElementById('status-temp');
  const statusLight = document.getElementById('status-light');

  if (tempEl && data.temperature !== undefined) {
    tempEl.innerText = `${data.temperature} °C`;
    if (data.temperature > 35) {
      statusTemp.innerText = 'Cảnh báo nóng!';
      statusTemp.style.color = '#ef4444';
      statusTemp.style.background = '#fee2e2';
    } else {
      statusTemp.innerText = 'Ổn định';
      statusTemp.style.color = '#15803d';
      statusTemp.style.background = '#f0fdf4';
    }
  }

  if (humEl && data.humidity !== undefined) {
    humEl.innerText = `${data.humidity} %`;
  }

  if (lightEl && data.light !== undefined) {
    lightEl.innerText = `${data.light} lux`;
    if (data.light < 300) {
      statusLight.innerText = 'Yếu';
      statusLight.style.color = '#b45309';
      statusLight.style.background = '#fef3c7';
    } else {
      statusLight.innerText = 'Đầy đủ';
      statusLight.style.color = '#15803d';
      statusLight.style.background = '#f0fdf4';
    }
  }
}

function initChart(historyData) {
  const ctx = document.getElementById('telemetryChart');
  if (!ctx) return;

  chartFullTimestamps = historyData.map(item => formatDateTime(item.measured_at));

  const labels = historyData.map(item => {
    const d = new Date(item.measured_at);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  });

  const temperatures = historyData.map(item => item.temperature);
  const humidities = historyData.map(item => item.humidity);
  const lights = historyData.map(item => item.light);

  if (telemetryChart) {
    telemetryChart.destroy();
  }

  telemetryChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'Nhiệt độ (°C)',
          data: temperatures,
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239, 68, 68, 0.08)',
          fill: true,
          tension: 0.35,
          yAxisID: 'y'
        },
        {
          label: 'Độ ẩm (%)',
          data: humidities,
          borderColor: '#0284c7',
          backgroundColor: 'rgba(2, 132, 199, 0.08)',
          fill: true,
          tension: 0.35,
          yAxisID: 'y'
        },
        {
          label: 'Ánh sáng (lux)',
          data: lights,
          borderColor: '#eab308',
          backgroundColor: 'rgba(234, 179, 8, 0.06)',
          fill: true,
          tension: 0.35,
          yAxisID: 'y' // Nhập 2 cột thành một cột duy nhất (chung trục y)
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        padding: { left: 0, right: 0, top: 10, bottom: 0 }
      },
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: true,
          backgroundColor: 'rgba(15, 23, 42, 0.92)',
          titleColor: '#38bdf8',
          titleFont: { size: 13, weight: 'bold' },
          bodyFont: { size: 12 },
          padding: 12,
          cornerRadius: 8,
          displayColors: true,
          callbacks: {
            title: function(items) {
              if (!items || items.length === 0) return '';
              const idx = items[0].dataIndex;
              return '📅 Thời gian: ' + (chartFullTimestamps[idx] || items[0].label);
            },
            label: function(ctx) {
              return ` ${ctx.dataset.label}: ${ctx.parsed.y}`;
            }
          }
        }
      },
      scales: {
        x: {
          display: isTimeAxisVisible,
          offset: false, // Dãn khoảng cách tối đa từ mép trái sang mép phải
          ticks: {
            maxRotation: 0,
            minRotation: 0,
            autoSkip: true,
            maxTicksLimit: 10,
            font: { size: 11, weight: '600' },
            color: '#64748b'
          },
          grid: {
            display: false, // Xóa hoàn toàn các dòng kẻ dọc
            drawBorder: false
          },
          border: {
            display: false // Xóa đường viền trục X
          }
        },
        y: {
          type: 'linear',
          display: true,
          position: 'left', // Một cột giá trị duy nhất ở bên trái
          beginAtZero: true,
          ticks: {
            font: { size: 11, weight: '600' },
            color: '#64748b'
          },
          grid: {
            display: false, // Xóa hoàn toàn các dòng kẻ ngang trong đồ thị
            drawBorder: false
          },
          border: {
            display: false // Xóa đường viền trục Y
          }
        }
      }
    }
  });
}

// Hàm ẩn / hiện trục thời gian X trên đồ thị
window.toggleTimeAxis = function() {
  if (!telemetryChart) return;
  isTimeAxisVisible = !isTimeAxisVisible;
  telemetryChart.options.scales.x.display = isTimeAxisVisible;
  telemetryChart.update();
  const textEl = document.getElementById('time-toggle-text');
  if (textEl) {
    textEl.innerText = isTimeAxisVisible ? 'Ẩn trục giờ' : 'Hiện trục giờ';
  }
};

function handleIncomingTelemetry(data) {
  // 1. Update Cards
  updateMetricCards(data);

  // 2. Update Chart live
  if (telemetryChart && currentView === 'dashboard') {
    const d = new Date(data.measured_at || Date.now());
    const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    const fullDate = formatDateTime(d);

    chartFullTimestamps.push(fullDate);
    telemetryChart.data.labels.push(label);
    telemetryChart.data.datasets[0].data.push(Number(data.temperature));
    telemetryChart.data.datasets[1].data.push(Number(data.humidity));
    telemetryChart.data.datasets[2].data.push(Number(data.light));

    // Keep max 20 points
    if (telemetryChart.data.labels.length > 20) {
      telemetryChart.data.labels.shift();
      chartFullTimestamps.shift();
      telemetryChart.data.datasets[0].data.shift();
      telemetryChart.data.datasets[1].data.shift();
      telemetryChart.data.datasets[2].data.shift();
    }
    telemetryChart.update('none'); // Cập nhật mượt mà liên tục theo thời gian thực
  }
}

// Device Control Logic
async function loadDevices() {
  const container = document.getElementById('device-list-container');
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/devices`);
    currentDevices = await res.json();

    container.innerHTML = currentDevices.map(dev => `
      <div class="device-item" id="device-item-${dev.code}">
        <div class="device-meta">
          <div class="bulb-icon ${dev.current_status === 'ON' ? 'active' : ''}" id="bulb-${dev.code}">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/></svg>
          </div>
          <div>
            <div class="device-name">${dev.name}</div>
            <div class="device-code">${dev.code}</div>
          </div>
        </div>

        <label class="switch-container" for="switch-${dev.code}">
          <input type="checkbox" class="switch-input" id="switch-${dev.code}" 
                 ${dev.current_status === 'ON' ? 'checked' : ''} 
                 onchange="onDeviceToggle('${dev.code}', this.checked)">
          <span class="switch-slider"></span>
        </label>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div style="color: var(--danger-color); padding: 10px;">Lỗi tải thiết bị: ${err.message}</div>`;
  }
}

async function onDeviceToggle(deviceCode, isChecked) {
  if (pendingDeviceToggles.has(deviceCode)) return;

  const action = isChecked ? 'ON' : 'OFF';
  const switchEl = document.getElementById(`switch-${deviceCode}`);
  const bulbEl = document.getElementById(`bulb-${deviceCode}`);

  // Giữ nguyên trạng thái cũ trong 850ms và hiện con trỏ chuột progress (hình 3)
  pendingDeviceToggles.add(deviceCode);
  if (switchEl) {
    switchEl.checked = !isChecked;
    switchEl.disabled = true;
  }
  setWaitingCursor(true);

  const waitDelay = new Promise(resolve => setTimeout(resolve, DEVICE_SWITCH_DELAY_MS));

  try {
    const fetchPromise = fetch(`${API_BASE}/api/devices/${deviceCode}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action })
    }).then(async res => ({ ok: res.ok, data: await res.json() }));

    const [result] = await Promise.all([fetchPromise, waitDelay]);

    if (result.ok && result.data.success) {
      const devName = result.data.deviceName || (deviceCode === 'LAMP_01' ? 'Đèn 1' : (deviceCode === 'LAMP_02' ? 'Đèn 2' : (deviceCode === 'LAMP_03' ? 'Đèn 3' : deviceCode)));
      if (switchEl) switchEl.checked = isChecked;
      if (bulbEl) {
        if (isChecked) bulbEl.classList.add('active');
        else bulbEl.classList.remove('active');
      }
      showToast(`${action === 'ON' ? 'Bật' : 'Tắt'} ${devName} thành công! (${result.data.latency_ms}ms)`, 'success');
    } else {
      showToast(result.data.message || 'Lỗi khi điều khiển thiết bị!', 'error');
    }
  } catch (err) {
    await waitDelay;
    console.error('Lỗi gửi lệnh toggle:', err);
    showToast('Lỗi gửi lệnh tới server!', 'error');
  } finally {
    pendingDeviceToggles.delete(deviceCode);
    if (switchEl) switchEl.disabled = false;
    if (pendingDeviceToggles.size === 0) setWaitingCursor(false);
  }
}

// Hàm Bật hết / Tắt hết tất cả các đèn
window.toggleAllDevices = async function(action) {
  const isChecked = (action === 'ON');
  const codes = ['LAMP_01', 'LAMP_02', 'LAMP_03'];

  codes.forEach(c => {
    pendingDeviceToggles.add(c);
    const switchEl = document.getElementById(`switch-${c}`);
    if (switchEl) switchEl.disabled = true;
  });
  setWaitingCursor(true);

  const waitDelay = new Promise(resolve => setTimeout(resolve, DEVICE_SWITCH_DELAY_MS));

  try {
    const promises = codes.map(c =>
        fetch(`${API_BASE}/api/devices/${c}/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action })
        }).then(r => r.json())
    );

    const [results] = await Promise.all([Promise.all(promises), waitDelay]);
    const allOk = results.every(r => r.success);

    codes.forEach((c, idx) => {
      if (results[idx] && results[idx].success) {
        const switchEl = document.getElementById(`switch-${c}`);
        const bulbEl = document.getElementById(`bulb-${c}`);
        if (switchEl) switchEl.checked = isChecked;
        if (bulbEl) {
          if (isChecked) bulbEl.classList.add('active');
          else bulbEl.classList.remove('active');
        }
      }
    });

    if (allOk) {
      showToast(`Đã ${action === 'ON' ? 'bật' : 'tắt'} tất cả các đèn thành công!`, 'success');
    } else {
      showToast('Có thiết bị phản hồi không thành công', 'warning');
    }
  } catch (err) {
    await waitDelay;
    console.error('Lỗi toggle all:', err);
    showToast('Lỗi kết nối tới máy chủ khi điều khiển tất cả!', 'error');
  } finally {
    codes.forEach(c => {
      pendingDeviceToggles.delete(c);
      const switchEl = document.getElementById(`switch-${c}`);
      if (switchEl) switchEl.disabled = false;
    });
    if (pendingDeviceToggles.size === 0) setWaitingCursor(false);
  }
};

function handleIncomingDeviceUpdate(data) {
  const { deviceCode, status } = data;
  if (pendingDeviceToggles.has(deviceCode)) return; // Chặn cập nhật sớm trong lúc chờ 850ms

  const switchEl = document.getElementById(`switch-${deviceCode}`);
  const bulbEl = document.getElementById(`bulb-${deviceCode}`);
  const isTurnedOn = (status === 'ON');
  if (switchEl) switchEl.checked = isTurnedOn;
  if (bulbEl) {
    if (isTurnedOn) bulbEl.classList.add('active');
    else bulbEl.classList.remove('active');
  }
}

// ======================= 2. SENSOR DATA VIEW (UC03) =======================

const SENSOR_COLUMNS_DEF = [
  { key: 'id', label: 'ID', width: '70px', render: item => `<td>${item.id}</td>` },
  { key: 'user_id', label: 'ID người dùng', width: '130px', render: item => `<td>${item.user_id || 1}</td>` },
  { 
    key: 'sensor_type', 
    label: 'Loại cảm biến', 
    render: item => {
      const typeStr = item.sensor_type || '';
      let typeClass = 'cell-temp';
      if (typeStr.includes('ẩm') || typeStr.includes('Độ ẩm')) typeClass = 'cell-hum';
      else if (typeStr.includes('sáng') || typeStr.includes('Ánh sáng')) typeClass = 'cell-light';
      return `<td class="${typeClass}">${item.sensor_type}</td>`;
    }
  },
  { 
    key: 'sensor_value', 
    label: 'Giá trị cảm biến', 
    render: item => {
      const typeStr = item.sensor_type || '';
      let valClass = 'cell-temp';
      if (typeStr.includes('ẩm') || typeStr.includes('Độ ẩm')) valClass = 'cell-hum';
      else if (typeStr.includes('sáng') || typeStr.includes('Ánh sáng')) valClass = 'cell-light';
      const valWithUnit = item.unit ? `${item.sensor_value} ${item.unit}`.replace(' °C', '°C').replace(' %', '%') : item.sensor_value;
      return `<td class="${valClass}">${valWithUnit}</td>`;
    }
  },
  { key: 'measured_at', label: 'Thời gian đo', render: item => `<td>${formatSensorTime(item.measured_at)}</td>` }
];

async function renderSensorTable(container) {
  container.innerHTML = `
    <div class="content-header" style="margin-bottom: 14px;">
      <h2 class="page-title" style="color: #2e7d32; font-size: 22px; font-weight: 700; text-transform: none; letter-spacing: normal;">Tra cứu lịch sử cảm biến</h2>
    </div>

    <!-- Filter Bar (Matching Screenshot 1) -->
    <div class="filter-bar">
      <div class="search-input-wrap">
        <svg class="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" class="search-input" id="sensor-search-input" 
               placeholder="12/08/2026,15:31:54,12/08/2026 15:31:54,20,12:34,12/8/2026-15/08/2026,..." 
               value="${sensorPageState.keyword}">
      </div>

<!-- Bộ lọc theo 3 loại cảm biến -->
      <select id="sensor-type-select" class="filter-col-select" onchange="onSensorTypeChange(this.value)">
        <option value="all" ${sensorPageState.sensorType === 'all' ? 'selected' : ''}>Tất cả</option>
        <option value="Nhiệt độ" ${sensorPageState.sensorType === 'Nhiệt độ' ? 'selected' : ''}>Nhiệt độ</option>
        <option value="Độ ẩm" ${sensorPageState.sensorType === 'Độ ẩm' ? 'selected' : ''}>Độ ẩm</option>
        <option value="Ánh sáng" ${sensorPageState.sensorType === 'Ánh sáng' ? 'selected' : ''}>Ánh sáng</option>
      </select>

      <button class="btn-filter-custom" onclick="filterSensorData()">Lọc</button>
      <button class="btn-refresh-custom" onclick="resetSensorFilter()" title="Làm mới">C</button>
    </div>

    <div class="table-summary-bar">
      <span class="table-total-count" id="sensor-total-count">Tổng: --</span>
    </div>

    <!-- Table Card -->
    <div class="table-card">
      <table class="custom-table">
        <thead id="sensor-table-head">
          <tr>
            <th style="width: 70px;">ID</th>
            <th style="width: 130px;">ID người dùng</th>
            <th>Loại cảm biến</th>
            <th>Giá trị cảm biến</th>
            <th>Thời gian đo</th>
          </tr>
        </thead>
        <tbody id="sensor-table-body">
          <tr><td colspan="5" style="text-align: center; padding: 24px;">Đang tải dữ liệu...</td></tr>
        </tbody>
      </table>

      <!-- Bottom Bar: Sort Dropdown & Pagination Controls -->
      <div class="table-bottom-bar">
        <div class="sort-select-wrap">
          <select id="sensor-sort-select" class="sort-select" onchange="changeSensorSort(this.value)">
            <option value="desc" ${sensorPageState.sort === 'desc' ? 'selected' : ''}>Giảm dần</option>
            <option value="asc" ${sensorPageState.sort === 'asc' ? 'selected' : ''}>Tăng dần</option>
          </select>
        </div>
        <div id="sensor-pagination-container"></div>
      </div>
    </div>
  `;

  // Dung Enter de thuc thi bo loc
  const searchInput = document.getElementById('sensor-search-input');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') filterSensorData();
    });
  }

  await loadSensorData();
}

async function loadSensorData() {
  const thead = document.getElementById('sensor-table-head');
  const tbody = document.getElementById('sensor-table-body');
  const totalEl = document.getElementById('sensor-total-count');
  if (!tbody || !thead) return;

  const { page, pageSize, sensorType, keyword, sort } = sensorPageState;
  const activeCols = SENSOR_COLUMNS_DEF;
  thead.innerHTML = `<tr>${activeCols.map(c => `<th ${c.width ? `style="width: ${c.width};"` : ''}>${c.label}</th>`).join('')}</tr>`;

  // Truyền riêng 2 tham số: sensorType (từ dropdown) và keyword (từ ô tìm kiếm thời gian)
  const url = `${API_BASE}/api/sensor-data?page=${page}&pageSize=${pageSize}&sensorType=${encodeURIComponent(sensorType)}&keyword=${encodeURIComponent(keyword)}&sort=${sort}`;

  try {
    const res = await fetch(url);
    const data = await res.json();

    sensorPageState.total = data.total;
    if (totalEl) totalEl.innerText = `Tổng:${data.total}`;

    if (!data.data || data.data.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${activeCols.length}" style="text-align: center; color: var(--text-muted); padding: 30px;">Không tìm thấy dữ liệu nào phù hợp!</td></tr>`;
      renderCustomPagination('sensor-pagination-container', data.page, data.totalPages, sensorPageState.pageSize, changeSensorPage, changeSensorPageSize);
      return;
    }

    tbody.innerHTML = data.data.map(item => `
      <tr>
        ${activeCols.map(c => c.render(item)).join('')}
      </tr>
    `).join('');

    renderCustomPagination('sensor-pagination-container', data.page, data.totalPages, sensorPageState.pageSize, changeSensorPage, changeSensorPageSize);
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="${activeCols.length}" style="text-align: center; color: var(--danger-color); padding: 20px;">Lỗi: ${err.message}</td></tr>`;
  }
}

// Chỉ chạy khi chọn dropdown loại cảm biến
function onSensorTypeChange(typeVal) {
  sensorPageState.sensorType = typeVal;
  sensorPageState.page = 1;
  loadSensorData();
}

// Chạy khi bấm nút "Lọc" hoặc nhấn Enter ở ô tìm kiếm
function filterSensorData() {
  const input = document.getElementById('sensor-search-input');
  const typeSelect = document.getElementById('sensor-type-select');
  if (input) sensorPageState.keyword = input.value.trim();
  if (typeSelect) sensorPageState.sensorType = typeSelect.value;
  sensorPageState.page = 1;
  loadSensorData();
}

// Chạy khi bấm nút làm mới "C"
function resetSensorFilter() {
  const input = document.getElementById('sensor-search-input');
  const typeSelect = document.getElementById('sensor-type-select');
  const sortSelect = document.getElementById('sensor-sort-select');
  if (input) input.value = '';
  if (typeSelect) typeSelect.value = 'all';
  if (sortSelect) sortSelect.value = 'desc';
  sensorPageState.keyword = '';
  sensorPageState.sensorType = 'all';
  sensorPageState.sort = 'desc';
  sensorPageState.page = 1;
  loadSensorData();
}

function changeSensorSort(sortVal) {
  sensorPageState.sort = sortVal;
  sensorPageState.page = 1;
  loadSensorData();
}

function changeSensorPage(p) {
  sensorPageState.page = p;
  loadSensorData();
}

function changeSensorPageSize(size) {
  sensorPageState.pageSize = parseInt(size, 10) || 10;
  sensorPageState.page = 1;
  loadSensorData();
}

// ======================= 3. ACTION HISTORY VIEW (UC05) =======================

const HISTORY_COLUMNS_DEF = [
  { key: 'id', label: 'ID', width: '70px', render: item => `<td>${item.id}</td>` },
  { key: 'user_id', label: 'ID người dùng', width: '120px', render: item => `<td>${item.user_id || 1}</td>` },
  { key: 'device_name', label: 'Tên thiết bị', render: item => `<td style="font-weight: 800;">${item.device_name || item.device_code || ''}</td>` },
  { 
    key: 'action', 
    label: 'Hành động', 
    render: item => {
      const act = (item.action || '').toUpperCase();
      const isTurnOn = act.includes('BẬT') || act === 'ON';
      const actClass = isTurnOn ? 'cell-act-on' : 'cell-act-off';
      const displayAct = isTurnOn ? 'BẬT' : 'TẮT';
      return `<td class="${actClass}">${displayAct}</td>`;
    }
  },
  { 
    key: 'status', 
    label: 'Trạng thái', 
    render: item => {
      const st = item.status || '';
      let stClass = 'cell-st-success';
      let displayStatus = st;
      if (st === 'SUCCESS' || st === 'Thành công') {
        stClass = 'cell-st-success';
        displayStatus = 'Thành công';
      } else if (st === 'FAILED' || st === 'Thất bại' || st === 'TIMEOUT') {
        stClass = 'cell-st-failed';
        displayStatus = 'Thất bại';
      } else if (st === 'Chờ' || st === 'PENDING') {
        stClass = 'cell-st-waiting';
        displayStatus = 'Chờ';
      }
      return `<td class="${stClass}">${displayStatus}</td>`;
    }
  },
  { key: 'respond_time', label: 'Thời gian phản hồi', render: item => `<td>${formatHistoryTime(item.respond_time || item.require_time)}</td>` },
  { 
    key: 'latency', 
    label: 'Độ trễ(ms)', 
    render: item => {
      const st = item.status || '';
      const isFailed = (st === 'FAILED' || st === 'Thất bại' || st === 'TIMEOUT');
      const latencyStr = (item.latency !== null && item.latency !== undefined && !isFailed) ? item.latency : '';
      return `<td>${latencyStr}</td>`;
    }
  }
];

async function renderActionHistoryTable(container) {
  container.innerHTML = `
    <div class="content-header" style="margin-bottom: 14px;">
      <h2 class="page-title" style="color: #2e7d32; font-size: 22px; font-weight: 700; text-transform: none; letter-spacing: normal;">Lịch sử hoạt động</h2>
    </div>

    <!-- Filter Bar (Matching Screenshot 2) -->
    <div class="filter-bar">
      <div class="search-input-wrap">
        <svg class="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" class="search-input" id="history-search-input" 
               placeholder="12/08/2026,15:31:54,12/08/2026 15:31:54,20,12:34,12/8/2026-15/08/2026,..." 
               value="${historyPageState.keyword}">
      </div>

      <!-- Bo loc theo cac cot trong csdl: khi chon se chi hien cot co ten tuong ung -->
      <select id="history-col-select" class="filter-col-select" onchange="onHistoryFilterChange(this.value)">
        <option value="all" ${historyPageState.filterValue === 'all' ? 'selected' : ''}>Tất cả</option>
        <optgroup label="Tên thiết bị">
          <option value="device_name:LAMP_01" ${historyPageState.filterValue === 'device_name:LAMP_01' ? 'selected' : ''}>LAMP_01</option>
          <option value="device_name:LAMP_02" ${historyPageState.filterValue === 'device_name:LAMP_02' ? 'selected' : ''}>LAMP_02</option>
          <option value="device_name:LAMP_03" ${historyPageState.filterValue === 'device_name:LAMP_03' ? 'selected' : ''}>LAMP_03</option>
        </optgroup>
        <optgroup label="Hành động">
          <option value="action:BẬT" ${historyPageState.filterValue === 'action:BẬT' ? 'selected' : ''}>BẬT</option>
          <option value="action:TẮT" ${historyPageState.filterValue === 'action:TẮT' ? 'selected' : ''}>TẮT</option>
        </optgroup>
        <optgroup label="Trạng thái">
          <option value="status:Thành công" ${historyPageState.filterValue === 'status:Thành công' ? 'selected' : ''}>Thành công</option>
          <option value="status:Thất bại" ${historyPageState.filterValue === 'status:Thất bại' ? 'selected' : ''}>Thất bại</option>
          <option value="status:Chờ" ${historyPageState.filterValue === 'status:Chờ' ? 'selected' : ''}>Chờ</option>
        </optgroup>
      </select>
      <button class="btn-filter-custom" onclick="filterActionHistory()">Lọc</button>
      <button class="btn-refresh-custom" onclick="resetActionHistoryFilter()" title="Làm mới">C</button>
    </div>

    <div class="table-summary-bar">
      <span class="table-total-count" id="history-total-count">Tổng: --</span>
    </div>

    <!-- Table Card -->
    <div class="table-card">
      <table class="custom-table">
        <thead id="history-table-head">
          <tr>
            <th style="width: 70px;">ID</th>
            <th style="width: 120px;">ID người dùng</th>
            <th>Tên thiết bị</th>
            <th>Hành động</th>
            <th>Trạng thái</th>
            <th>Thời gian phản hồi</th>
            <th>Độ trễ(ms)</th>
          </tr>
        </thead>
        <tbody id="history-table-body">
          <tr><td colspan="7" style="text-align: center; padding: 24px;">Đang tải dữ liệu...</td></tr>
        </tbody>
      </table>

      <!-- Bottom Bar: Sort Dropdown & Pagination Controls -->
      <div class="table-bottom-bar">
        <div class="sort-select-wrap">
          <select id="history-sort-select" class="sort-select" onchange="changeHistorySort(this.value)">
            <option value="desc" ${historyPageState.sort === 'desc' ? 'selected' : ''}>Giảm dần</option>
            <option value="asc" ${historyPageState.sort === 'asc' ? 'selected' : ''}>Tăng dần</option>
          </select>
        </div>
        <div id="history-pagination-container"></div>
      </div>
    </div>
  `;

  const searchInput = document.getElementById('history-search-input');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') filterActionHistory();
    });
  }

  await loadActionHistoryData();
}

async function loadActionHistoryData() {
  const thead = document.getElementById('history-table-head');
  const tbody = document.getElementById('history-table-body');
  const totalEl = document.getElementById('history-total-count');
  if (!tbody || !thead) return;

  const { page, pageSize, filterValue, keyword, sort } = historyPageState;

  // Luôn giữ nguyên đầy đủ 7 cột của bảng
  const activeCols = HISTORY_COLUMNS_DEF;
  thead.innerHTML = `<tr>${activeCols.map(c => `<th ${c.width ? `style="width: ${c.width};"` : ''}>${c.label}</th>`).join('')}</tr>`;

  let filterCol = 'all';
  let filterVal = '';
  if (filterValue && filterValue !== 'all' && filterValue.includes(':')) {
    const idx = filterValue.indexOf(':');
    filterCol = filterValue.slice(0, idx);
    filterVal = filterValue.slice(idx + 1);
  }

  const url = `${API_BASE}/api/action-history?page=${page}&pageSize=${pageSize}&filterCol=${encodeURIComponent(filterCol)}&filterVal=${encodeURIComponent(filterVal)}&keyword=${encodeURIComponent(keyword)}&sort=${sort}`;

  try {
    const res = await fetch(url);
    const data = await res.json();

    historyPageState.total = data.total;
    if (totalEl) totalEl.innerText = `Tổng:${data.total}`;

    if (!data.data || data.data.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${activeCols.length}" style="text-align: center; color: var(--text-muted); padding: 30px;">Không tìm thấy lịch sử nào!</td></tr>`;
      renderCustomPagination('history-pagination-container', data.page, data.totalPages, historyPageState.pageSize, changeHistoryPage, changeHistoryPageSize);
      return;
    }

    tbody.innerHTML = data.data.map(item => `
      <tr>
        ${activeCols.map(c => c.render(item)).join('')}
      </tr>
    `).join('');

    renderCustomPagination('history-pagination-container', data.page, data.totalPages, historyPageState.pageSize, changeHistoryPage, changeHistoryPageSize);
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="${activeCols.length}" style="text-align: center; color: var(--danger-color); padding: 20px;">Lỗi: ${err.message}</td></tr>`;
  }
}

function onHistoryFilterChange(val) {
  historyPageState.filterValue = val;
  historyPageState.page = 1;
  loadActionHistoryData();
}

function filterActionHistory() {
  const input = document.getElementById('history-search-input');
  const colSelect = document.getElementById('history-col-select');
  if (input) historyPageState.keyword = input.value.trim();
  if (colSelect) historyPageState.filterValue = colSelect.value;
  historyPageState.page = 1;
  loadActionHistoryData();
}

function resetActionHistoryFilter() {
  const input = document.getElementById('history-search-input');
  const colSelect = document.getElementById('history-col-select');
  const sortSelect = document.getElementById('history-sort-select');
  if (input) input.value = '';
  if (colSelect) colSelect.value = 'all';
  if (sortSelect) sortSelect.value = 'desc';
  historyPageState.keyword = '';
  historyPageState.filterValue = 'all';
  historyPageState.sort = 'desc';
  historyPageState.page = 1;
  loadActionHistoryData();
}

function resetActionHistoryFilter() {
  const input = document.getElementById('history-search-input');
  const colSelect = document.getElementById('history-col-select');
  const sortSelect = document.getElementById('history-sort-select');
  if (input) input.value = '';
  if (colSelect) colSelect.value = 'all';
  if (sortSelect) sortSelect.value = 'desc';
  historyPageState.keyword = '';
  historyPageState.column = 'all';
  historyPageState.sort = 'desc';
  historyPageState.page = 1;
  loadActionHistoryData();
}

function changeHistorySort(sortVal) {
  historyPageState.sort = sortVal;
  historyPageState.page = 1;
  loadActionHistoryData();
}

function changeHistoryPage(p) {
  historyPageState.page = p;
  loadActionHistoryData();
}

function changeHistoryPageSize(size) {
  historyPageState.pageSize = parseInt(size, 10) || 10;
  historyPageState.page = 1;
  loadActionHistoryData();
}

// Phan trang
function renderCustomPagination(elementId, currentPage, totalPages, pageSize, onPageChange, onPageSizeChange) {
  const container = document.getElementById(elementId);
  if (!container) return;

  if (totalPages <= 0) totalPages = 1;

  let html = `<div class="table-pagination-group">`;

  // Các nút điều hướng về trang trước nếu cần
  if (currentPage > 1) {
    html += `<button class="page-nav-arrow" title="Trang đầu" onclick="${onPageChange.name}(1)">&lt;&lt;</button>`;
    html += `<button class="page-nav-arrow" title="Trang trước" onclick="${onPageChange.name}(${currentPage - 1})">&lt;</button>`;
  }

  // Hien thi so trang
  const pages = [];
  if (totalPages <= 5) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (currentPage > 3) pages.push('...');
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(totalPages - 1, currentPage + 1);
    for (let i = start; i <= end; i++) {
      if (!pages.includes(i)) pages.push(i);
    }
    if (currentPage < totalPages - 2) pages.push('...');
    if (!pages.includes(totalPages)) pages.push(totalPages);
  }

  pages.forEach(p => {
    if (p === '...') {
      html += `<span style="font-weight: 700; color: #000; padding: 0 4px;">...</span>`;
    } else {
      const isActive = (p === currentPage);
      html += `<button class="page-num-btn ${isActive ? 'active' : ''}" onclick="${onPageChange.name}(${p})">${p}</button>`;
    }
  });

  // Tuy chon page size,dang dropdown
  html += `
    <select class="page-size-select" onchange="${onPageSizeChange.name}(this.value)">
      <option value="10" ${pageSize === 10 ? 'selected' : ''}>10/trang</option>
      <option value="5" ${pageSize === 5 ? 'selected' : ''}>5/trang</option>
      <option value="20" ${pageSize === 20 ? 'selected' : ''}>20/trang</option>
      <option value="50" ${pageSize === 50 ? 'selected' : ''}>50/trang</option>
    </select>
  `;

  // Chuyển trang(> và >>)
  html += `<button class="page-nav-arrow" ${currentPage >= totalPages ? 'disabled' : ''} title="Trang tiếp" onclick="${onPageChange.name}(${currentPage + 1})">&gt;</button>`;
  html += `<button class="page-nav-arrow" ${currentPage >= totalPages ? 'disabled' : ''} title="Trang cuối" onclick="${onPageChange.name}(${totalPages})">&gt;&gt;</button>`;

  html += `</div>`;
  container.innerHTML = html;
}

// Giao dien nguoi dung va duong dan
async function renderProfile(container) {
  let currentUser = {
    user_name: 'admin',
    full_name: 'Nguyễn Ngọc Minh',
    student_code: 'B23DCAT197',
    class_code: 'D23CQAT00-B'
  };
  try {
    const raw = localStorage.getItem('user');
    if (raw) currentUser = { ...currentUser, ...JSON.parse(raw) };
  } catch (e) {}

  container.innerHTML = `
    <div class="content-header">
      <div>
        <h2 class="page-title">Hồ sơ người dùng</h2>
        <p class="page-subtitle">Thông tin sinh viên thực hiện & liên kết tài nguyên đồ án BTL IoT</p>
      </div>
    </div>

    <!-- 2 Column Profile Grid (Matching Report Figure 9 Page 19) -->
    <div class="profile-grid">
      <!-- Left: Student Info -->
      <div class="profile-card">
        <div class="profile-avatar-wrap">
          <div class="avatar-large">
            <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          </div>
          <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px;">Tải ảnh lên</button>
          <div style="font-size: 16px; font-weight: 700; color: var(--primary-color); margin-top: 10px;">${currentUser.user_name}</div>
          <div style="font-size: 13px; color: var(--text-muted); font-weight: 600;">${currentUser.full_name}</div>
        </div>

        <div class="profile-field-row">
          <div class="profile-field-label">Mã sinh viên:</div>
          <div class="profile-field-pill">${currentUser.student_code}</div>
        </div>

        <div class="profile-field-row">
          <div class="profile-field-label">Lớp hành chính:</div>
          <div class="profile-field-pill">${currentUser.class_code}</div>
        </div>

        <div class="profile-field-row">
          <div class="profile-field-label">Lớp học phần:</div>
          <div class="profile-field-pill">IoT và ứng dụng</div>
        </div>

        <!-- Xu ly dang xuat khoi tai khoan hien tai -->
        <div style="margin-top: 24px; text-align: center;">
          <button id="btn-profile-logout" class="btn btn-outline" style="width: 100%; border-color: #ef4444; color: #ef4444; background: #fff5f5; display: flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 16px; font-weight: 700; border-radius: 8px; cursor: pointer; transition: all 0.2s;" onclick="handleLogout()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            <span>Đăng xuất tài khoản</span>
          </button>
        </div>
      </div>

      <!-- Right: Resource Links -->
      <div class="profile-card">
        <div style="font-size: 15px; font-weight: 700; margin-bottom: 20px;">Liên kết tài nguyên:</div>

        <!-- 1. GitHub -->
        <div class="resource-link-item">
          <div class="resource-meta">
            <div class="resource-icon" style="background: #f1f5f9; color: #1e293b;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>
            </div>
            <div class="resource-desc">
              <h5>1. Link GitHub Repo mã nguồn</h5>
              <p>Frontend, Backend và Firmware ESP32</p>
            </div>
          </div>
          <a href="https://github.com/waNttokNoWAll2/BTL-IoT" target="_blank" class="btn btn-primary" style="padding: 6px 12px; font-size: 12px; text-decoration: none;">Mở Repo</a>
        </div>

        <!-- 2. Figma -->
        <div class="resource-link-item">
          <div class="resource-meta">
            <div class="resource-icon" style="background: #fdf2f8; color: #db2777;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 5.5A3.5 3.5 0 0 1 8.5 2H12v7H8.5A3.5 3.5 0 0 1 5 5.5z"/><path d="M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2z"/><path d="M12 12.5a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0z"/><path d="M5 19.5A3.5 3.5 0 0 1 8.5 16H12v3.5a3.5 3.5 0 1 1-7 0z"/><path d="M5 12.5A3.5 3.5 0 0 1 8.5 9H12v7H8.5A3.5 3.5 0 0 1 5 12.5z"/></svg>
            </div>
            <div class="resource-desc">
              <h5>2. Link Figma giao diện</h5>
              <p>UI/UX và wireframe</p>
            </div>
          </div>
          <a href="https://www.figma.com/design/KJ8Gi0IPB3qxNjFVeffX9e/Dashboard?node-id=171-384&t=cGaKjWPmVR4uikXL-0" target="_blank" class="btn btn-primary" style="padding: 6px 12px; font-size: 12px; text-decoration: none;">Xem Figma</a>
        </div>

        <!-- 3. Postman (Updated from Swagger as requested!) -->
        <div class="resource-link-item">
          <div class="resource-meta">
            <div class="resource-icon" style="background: #fff7ed; color: #ea580c;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8l4 4-4 4M8 12h8"/></svg>
            </div>
            <div class="resource-desc">
              <h5>3. Tài liệu Postman API</h5>
              <p>Đặc tả các RESTful API endpoints</p>
            </div>
          </div>
          <a href="https://documenter.getpostman.com" target="_blank" class="btn btn-primary" style="padding: 6px 12px; font-size: 12px; text-decoration: none;">Tài liệu API</a>
        </div>

        <!-- 4. PDF Report -->
        <div class="resource-link-item">
          <div class="resource-meta">
            <div class="resource-icon" style="background: #fee2e2; color: #dc2626;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            </div>
            <div class="resource-desc">
              <h5>4. Báo cáo dạng PDF</h5>
              <p>Báo cáo BTL IoT PTIT hoàn chỉnh</p>
            </div>
          </div>
          <button class="btn btn-primary" style="padding: 6px 12px; font-size: 12px;" onclick="showToast('Đang tải file báo cáo BTL...', 'success')">Tải tài liệu</button>
        </div>
      </div>
    </div>
  `;
}

//Dang ky va dang nhap
let isRegisterMode = false;

function showAuthScreen(mode = 'login') {
  const authScreen = document.getElementById('auth-screen');
  const appContainer = document.querySelector('.app-container');
  if (appContainer) appContainer.style.display = 'none';
  if (authScreen) authScreen.style.display = 'flex';

  setAuthMode(mode === 'register');
}

function hideAuthScreen() {
  const authScreen = document.getElementById('auth-screen');
  const appContainer = document.querySelector('.app-container');
  if (authScreen) authScreen.style.display = 'none';
  if (appContainer) appContainer.style.display = 'flex';
}

function setAuthMode(isRegister) {
  isRegisterMode = isRegister;
  const formTitle = document.getElementById('auth-form-title');
  const formDesc = document.getElementById('auth-form-desc');
  const submitBtn = document.getElementById('auth-submit-btn');
  const togglePrompt = document.getElementById('auth-toggle-prompt');
  const toggleBtn = document.getElementById('auth-toggle-btn');
  const registerFields = document.getElementById('register-fields');
  const demoHint = document.getElementById('demo-account-hint');

  if (isRegister) {
    if (formTitle) formTitle.innerText = 'Đăng ký tài khoản mới';
    if (formDesc) formDesc.innerText = 'Nhập thông tin sinh viên theo mẫu CSDL trong tài liệu';
    if (submitBtn) submitBtn.innerText = 'Đăng ký tài khoản';
    if (togglePrompt) togglePrompt.innerText = 'Đã có tài khoản?';
    if (toggleBtn) toggleBtn.innerText = 'Quay lại Đăng nhập';
    if (registerFields) registerFields.style.display = 'block';
    if (demoHint) demoHint.style.display = 'none';

    // Xóa trắng form khi sang màn đăng ký để người dùng nhập mới
    const u = document.getElementById('auth-username');
    const p = document.getElementById('auth-password');
    const cp = document.getElementById('auth-confirmpassword');
    const fn = document.getElementById('auth-fullname');
    const sc = document.getElementById('auth-studentcode');
    const cc = document.getElementById('auth-classcode');
    if (u && u.value === 'admin') u.value = '';
    if (p && p.value === 'admin12@') p.value = '';
    if (cp) cp.value = '';
    if (fn) fn.value = '';
    if (sc) sc.value = '';
    if (cc) cc.value = '';
  } else {
    if (formTitle) formTitle.innerText = 'Đăng nhập hệ thống';
    if (formDesc) formDesc.innerText = 'Nhập thông tin tài khoản để truy cập hệ thống';
    if (submitBtn) submitBtn.innerText = 'Đăng nhập';
    if (togglePrompt) togglePrompt.innerText = 'Chưa có tài khoản?';
    if (toggleBtn) toggleBtn.innerText = 'Đăng ký tài khoản';
    if (registerFields) registerFields.style.display = 'none';
    if (demoHint) demoHint.style.display = 'block';
  }
}

window.fillDemoAccount = function() {
  const u = document.getElementById('auth-username');
  const p = document.getElementById('auth-password');
  if (u) u.value = 'admin';
  if (p) p.value = 'admin12@';
  showToast('Đã điền tài khoản mẫu: admin / admin12@', 'info');
};

// Xử lý Đăng xuất từ trang Hồ sơ -> Ra màn hình đăng nhập
window.handleLogout = function() {
  localStorage.removeItem('token');
  localStorage.removeItem('username');
  localStorage.removeItem('user');
  localStorage.setItem('isLoggedIn', 'false');
  showToast('Đã đăng xuất tài khoản thành công!', 'success');
  showAuthScreen('login');
};

function setupAuthHandlers() {
  const toggleBtn = document.getElementById('auth-toggle-btn');
  const authForm = document.getElementById('auth-form');

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      setAuthMode(!isRegisterMode);
    });
  }

  if (authForm) {
    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('auth-username').value.trim();
      const password = document.getElementById('auth-password').value.trim();

      if (!username || !password) {
        showToast('Vui lòng nhập tên đăng nhập và mật khẩu!', 'error');
        return;
      }

      if (isRegisterMode) {
        const confirmPass = document.getElementById('auth-confirmpassword').value.trim();
        const fullName = document.getElementById('auth-fullname').value.trim();
        const studentCode = document.getElementById('auth-studentcode').value.trim();
        const classCode = document.getElementById('auth-classcode').value.trim();

        if (password !== confirmPass) {
          showToast('Mật khẩu xác nhận không trùng khớp!', 'error');
          return;
        }
        if (!fullName || !studentCode || !classCode) {
          showToast('Vui lòng nhập đầy đủ họ tên, mã sinh viên và lớp hành chính theo mẫu CSDL!', 'error');
          return;
        }

        const payload = {
          user_name: username,
          password: password,
          full_name: fullName,
          student_code: studentCode,
          class_code: classCode
        };

        try {
          const res = await fetch(`${API_BASE}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const data = await res.json();

          if (res.ok && data.success) {
            localStorage.setItem('token', data.token);
            localStorage.setItem('username', data.user.user_name);
            localStorage.setItem('user', JSON.stringify(data.user));
            localStorage.setItem('isLoggedIn', 'true');

            const sideUser = document.getElementById('sidebar-username');
            if (sideUser) sideUser.innerText = data.user.user_name;

            showToast(`Đăng ký thành công! Chào mừng ${data.user.full_name}`, 'success');
            hideAuthScreen();
            navigateTo('dashboard');
          } else {
            showToast(data.message || 'Lỗi đăng ký tài khoản!', 'error');
          }
        } catch (err) {
          showToast('Không thể kết nối tới máy chủ!', 'error');
        }
      } else {
        // LOGIN
        try {
          const res = await fetch(`${API_BASE}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_name: username, password: password })
          });
          const data = await res.json();

          if (res.ok && data.success) {
            localStorage.setItem('token', data.token);
            localStorage.setItem('username', data.user.user_name);
            localStorage.setItem('user', JSON.stringify(data.user));
            localStorage.setItem('isLoggedIn', 'true');

            const sideUser = document.getElementById('sidebar-username');
            if (sideUser) sideUser.innerText = data.user.user_name;

            showToast(`Đăng nhập thành công! Chào mừng ${data.user.user_name}`, 'success');
            hideAuthScreen();
            navigateTo('dashboard');
          } else {
            showToast(data.message || 'Tên đăng nhập hoặc mật khẩu không chính xác!', 'error');
          }
        } catch (err) {
          showToast('Không thể kết nối tới máy chủ!', 'error');
        }
      }
    });
  }
}

// ======================= INITIALIZATION =======================
document.addEventListener('DOMContentLoaded', () => {
  // 1. Navigation Click Handlers
  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', () => {
      const view = el.dataset.view;
      if (view) navigateTo(view);
    });
  });

  // 2. Setup Auth Screen Handlers
  setupAuthHandlers();

  // 3. Connect WebSocket for Realtime Sensor Telemetry & Device Updates
  setupWebSocket();

  // 4. Cấu hình để khi nhập địa chỉ web vào trình duyệt sẽ mở được ngay màn hình chính
  const initialHash = window.location.hash.replace('#', '');
  if (initialHash === 'login' || initialHash === 'register') {
    showAuthScreen(initialHash);
  } else {
    // Luôn mở thẳng Dashboard ngay khi truy cập địa chỉ web
    hideAuthScreen();
    const savedUsername = localStorage.getItem('username') || 'admin';
    const sideUser = document.getElementById('sidebar-username');
    if (sideUser) sideUser.innerText = savedUsername;
  }

  // 5. Initial View (Supports hash routing like #profile, #sensors, #history)
  if (!['login', 'register'].includes(initialHash)) {
    const initialView = initialHash || 'dashboard';
    navigateTo(['dashboard', 'sensors', 'history', 'profile'].includes(initialView) ? initialView : 'dashboard');
  }

  window.addEventListener('hashchange', () => {
    const v = window.location.hash.replace('#', '');
    if (v === 'login' || v === 'register') {
      showAuthScreen(v);
    } else if (['dashboard', 'sensors', 'history', 'profile'].includes(v)) {
      hideAuthScreen();
      navigateTo(v);
    }
  });
});
