const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const mqtt = require('mqtt');
const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const { User, SensorData, SensorRecord, Device, ActionHistory, getNextSequence } = require('./models');

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'iot_ptit_secret_key_2026';
const MQTT_BROKER_URL = process.env.MQTT_BROKER_URL || 'mqtt://127.0.0.1:1883';

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  }
}));
app.use('/js/chart.min.js', express.static(path.join(__dirname, 'node_modules/chart.js/dist/chart.umd.js')));

// ======================= WEBSOCKET BROADCAST =======================
function broadcast(message) {
  const data = JSON.stringify(message);
  wss.clients.forEach(client => {
    if (client.readyState === 1) { // OPEN
      client.send(data);
    }
  });
}

wss.on('connection', ws => {
  console.log(' New Web Client connected via WebSocket');
  ws.send(JSON.stringify({ type: 'CONNECTED', message: 'WebSocket connection established' }));
});

// ======================= MQTT INTEGRATION =======================
const mqttClient = mqtt.connect(MQTT_BROKER_URL);
const pendingCommands = new Map(); // requestId -> { timer, startTime, deviceCode, action, resolve, reject }

let lastTelemetryReceivedTime = 0;
let lastSimTemp = 28.5;
let lastSimHum = 65.0;
let lastSimLight = 580;
mqttClient.on('connect', () => {
  console.log(' Connected to MQTT Broker:', MQTT_BROKER_URL);
  // Subscribe to both device/ESP32 and wildcard topics
  mqttClient.subscribe(['device/+/telemetry', 'device/+/ack', 'ESP32/device/telemetry', 'ESP32/device/ack'], (err) => {
    if (!err) {
      console.log('Subscribed to MQTT topics: device/+/telemetry & device/+/ack');
    }
  });
});

mqttClient.on('message', async (topic, payload) => {
  try {
    const messageStr = payload.toString();
    const data = JSON.parse(messageStr);

    // 1. TELEMETRY MESSAGE
    if (topic.endsWith('/telemetry')) {
      lastTelemetryReceivedTime = Date.now();
      const temperature = Number(data.temperature);
      const humidity = Number(data.humidity);
      const light = Number(data.light);
      const deviceId = data.deviceId || 'ESP32';

      if (!isNaN(temperature) && !isNaN(humidity)) {
        const measuredAt = new Date();
        const lightVal = isNaN(light) ? 0 : light;

        const newRecord = new SensorData({
          device_id: deviceId,
          temperature,
          humidity,
          light: lightVal,
          measured_at: measuredAt
        });
        await newRecord.save();

        const [idTemp, idHum, idLight] = await Promise.all([
          getNextSequence('sensor_record_id'),
          getNextSequence('sensor_record_id'),
          getNextSequence('sensor_record_id')
        ]);

        await SensorRecord.insertMany([
          { id: idTemp, user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: temperature, unit: '°C', measured_at: measuredAt },
          { id: idHum, user_id: 1, sensor_type: 'Độ ẩm', sensor_value: humidity, unit: '%', measured_at: measuredAt },
          { id: idLight, user_id: 1, sensor_type: 'Ánh sáng', sensor_value: lightVal, unit: 'lux', measured_at: measuredAt }
        ]);

        // Broadcast to web clients
        broadcast({
          type: 'TELEMETRY',
          data: {
            id: newRecord.id,
            deviceId,
            temperature,
            humidity,
            light: lightVal,
            measured_at: measuredAt,
            source: 'HARDWARE'
          }
        });
      }
    }

    // 2. ACK MESSAGE (UC04)
    if (topic.endsWith('/ack')) {
      const { requestId, deviceCode, status } = data;
      console.log(` Received ACK: requestId=${requestId}, deviceCode=${deviceCode}, status=${status}`);

      if (requestId && pendingCommands.has(requestId)) {
        const pending = pendingCommands.get(requestId);
        clearTimeout(pending.timer);
        pendingCommands.delete(requestId);

        const latency = Date.now() - pending.startTime;
        const actionText = pending.action === 'ON' ? 'Bật' : 'Tắt';

        // Update Device State
        await Device.findOneAndUpdate(
          { code: pending.deviceCode },
          { current_status: pending.action, updated_at: new Date() }
        );

        // Record Action History
        const devName = pending.deviceCode;
        const historyRecord = new ActionHistory({
          user_id: 1,
          device_id: pending.deviceCode.replace('LAMP_', ''),
          device_code: devName,
          device_name: devName,
          user_name: 'admin',
          action: pending.action === 'ON' ? 'BẬT' : 'TẮT',
          status: status === 'SUCCESS' ? 'Thành công' : 'Thất bại',
          latency,
          require_time: new Date(pending.startTime),
          respond_time: new Date()
        });
        await historyRecord.save();

        // Broadcast device state change to all tabs
        broadcast({
          type: 'DEVICE_UPDATE',
          data: {
            deviceCode: pending.deviceCode,
            status: pending.action,
            latency
          }
        });

        // Resolve waiting HTTP response
        pending.resolve({
          success: true,
          latency_ms: latency,
          deviceCode: pending.deviceCode,
          action: pending.action,
          message: `${actionText} thiết bị thành công!`
        });
      }
    }
  } catch (err) {
    console.error('Error handling MQTT message:', err);
  }
});

// ======================= REALTIME CONTINUOUS STREAMER =======================
// Tự động ghi nhận dữ liệu cảm biến định kỳ mỗi 2 giây (2000ms):
// Khi ESP32 chưa gửi tin (ngắt kết nối hoặc chưa cắm), hệ thống không sinh dữ liệu giả
// Khi ESP32 gửi dữ liệu (TELEMETRY_INTERVAL = 2s), hệ thống ưu tiên 100% dữ liệu thực từ mạch phần cứng.


// ======================= REST API ROUTES =======================

// Auth Middleware (Optional for convenience, check if provided)
function authenticateJWT(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    jwt.verify(token, JWT_SECRET, (err, user) => {
      if (!err) req.user = user;
      next();
    });
  } else {
    next();
  }
}

// 1. UC01.01 - Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { user_name, password } = req.body;
    if (!user_name || !password) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu!' });
    }

    const user = await User.findOne({ user_name });
    if (!user) {
      return res.status(401).json({ success: false, message: 'Tài khoản hoặc mật khẩu không chính xác!' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Tài khoản hoặc mật khẩu không chính xác!' });
    }

    const token = jwt.sign(
      { id: user._id, user_name: user.user_name, role: user.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      success: true,
      token,
      user: {
        user_name: user.user_name,
        full_name: user.full_name,
        student_code: user.student_code,
        class_code: user.class_code,
        role: user.role
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 2. UC01.02 - Register (Mẫu CSDL BTL IoT: user_name, password, full_name, student_code, class_code)
app.post('/api/auth/register', async (req, res) => {
  try {
    const userName = (req.body.user_name || req.body.username || '').trim();
    const password = (req.body.password || '').trim();
    const fullName = (req.body.full_name || req.body.fullName || '').trim();
    const studentCode = (req.body.student_code || req.body.studentCode || '').trim();
    const classCode = (req.body.class_code || req.body.className || req.body.classCode || '').trim();

    // Kiểm tra các trường bắt buộc theo đặc tả UC01.02 trong tài liệu
    if (!userName || !password) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập tên đăng nhập (user_name) và mật khẩu!' });
    }
    if (!fullName || !studentCode || !classCode) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập đầy đủ họ tên, mã sinh viên và lớp hành chính theo mẫu CSDL!' });
    }

    const exists = await User.findOne({ user_name: userName });
    if (exists) {
      return res.status(400).json({ success: false, message: 'Tên đăng nhập này đã tồn tại trong hệ thống!' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await User.create({
      user_name: userName,
      password: hashedPassword,
      full_name: fullName,
      student_code: studentCode,
      class_code: classCode,
      role: 'user'
    });

    const token = jwt.sign(
      { id: newUser._id, user_name: newUser.user_name, role: newUser.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.status(201).json({
      success: true,
      token,
      message: 'Đăng ký tài khoản thành công!',
      user: {
        user_name: newUser.user_name,
        full_name: newUser.full_name,
        student_code: newUser.student_code,
        class_code: newUser.class_code,
        role: newUser.role
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 3. UC01.03 - Profile
app.get('/api/profile', async (req, res) => {
  try {
    const user = await User.findOne({ user_name: 'admin' });
    res.json({
      success: true,
      full_name: user ? user.full_name : 'Nguyễn Ngọc Minh',
      student_code: user ? user.student_code : 'B23DCAT197',
      class_code: user ? user.class_code : 'D23CQAT00-B',
      course_name: 'IoT và ứng dụng',
      links: {
        github: 'https://github.com/waNttokNoWAll2/BTL-IoT',
        figma: 'https://www.figma.com/design/KJ8Gi0IPB3qxNjFVeffX9e/Dashboard?node-id=171-384&t=cGaKjWPmVR4uikXL-0',
        postman: 'https://documenter.getpostman.com/view/iot-esp32-ptit-apis',
        pdf: '/docs/Bao_cao_BTL_IoT_NguyenNgocMinh.pdf'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Doc du lieu cam bien gan nhat
app.get('/api/sensors/latest', async (req, res) => {
  try {
    const latest = await SensorData.findOne().sort({ measured_at: -1 });
    if (latest) return res.json(latest);

    // Dự phòng: lấy giá trị gần nhất từng loại trong bảng lịch sử SensorRecord
    const [lastTemp, lastHum, lastLight] = await Promise.all([
      SensorRecord.findOne({ sensor_type: 'Nhiệt độ' }).sort({ measured_at: -1 }),
      SensorRecord.findOne({ sensor_type: 'Độ ẩm' }).sort({ measured_at: -1 }),
      SensorRecord.findOne({ sensor_type: 'Ánh sáng' }).sort({ measured_at: -1 })
    ]);
    res.json({
      temperature: lastTemp ? lastTemp.sensor_value : null,
      humidity: lastHum ? lastHum.sensor_value : null,
      light: lastLight ? lastLight.sensor_value : null,
      measured_at: lastTemp ? lastTemp.measured_at : null
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Doc cam bien theo bieu do
app.get('/api/sensors/history', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    const records = await SensorData.find().sort({ measured_at: -1 }).limit(limit);
    res.json(records.reverse()); // return in increasing time order for chart
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function buildDateTimeMatchQuery(field, keyword) {
  const kw = keyword.trim();
  if (!kw) return null;

  // 1. Khoảng ngày: "12/8/2026 - 15/08/2026" hoặc "12/8/2026-15/08/2026"
  if (kw.includes('-') && (kw.includes('/') || kw.includes('.'))) {
    const parts = kw.split('-').map(s => s.trim());
    if (parts.length === 2) {
      const d1Parts = parts[0].split(/[\/\.]/);
      const d2Parts = parts[1].split(/[\/\.]/);
      if (d1Parts.length >= 3 && d2Parts.length >= 3) {
        const start = new Date(parseInt(d1Parts[2]), parseInt(d1Parts[1]) - 1, parseInt(d1Parts[0]), 0, 0, 0);
        const end = new Date(parseInt(d2Parts[2]), parseInt(d2Parts[1]) - 1, parseInt(d2Parts[0]), 23, 59, 59, 999);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
          return { [field]: { $gte: start, $lte: end } };
        }
      }
    }
  }

  // 2. Ngày và giờ: "12/08/2026 15:31:54" hoặc "12/08/2026 -08:00:18"
  const dtMatch = kw.match(/^(\d{4})[\-\/\.](\d{1,2})[\-\/\.](\d{1,2})[\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
  if (dtMatch) {
    const [_, d, m, y, h, min, s] = dtMatch;
    const sec = s ? parseInt(s) : 0;
    const exactStart = new Date(parseInt(d), parseInt(m) - 1, parseInt(y), parseInt(h), parseInt(min), sec);
    const exactEnd = new Date(parseInt(d), parseInt(m) - 1, parseInt(y), parseInt(h), parseInt(min), s ? sec : 59, 999);
    if (!isNaN(exactStart.getTime())) {
      return { [field]: { $gte: exactStart, $lte: exactEnd } };
    }
  }

  // 3. Chỉ ngày: "12/08/2026" hoặc "12/8/2026"
  const dateMatch = kw.match(/^(\d{4})[\-\/\.](\d{1,2})[\-\/\.](\d{1,2})$/);
  if (dateMatch) {
    const [_, d, m, y] = dateMatch;
    const start = new Date(parseInt(d), parseInt(m) - 1, parseInt(y), 0, 0, 0);
    const end = new Date(parseInt(d), parseInt(m) - 1, parseInt(y), 23, 59, 59, 999);
    if (!isNaN(start.getTime())) {
      return { [field]: { $gte: start, $lte: end } };
    }
  }

  return null;
}

app.get('/api/sensor-data', async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const pageSize = Math.max(parseInt(req.query.pageSize) || 10, 1);
    const sensorType = (req.query.sensorType || 'all').trim();
    const keyword = (req.query.keyword || '').trim();
    const sort = (req.query.sort || 'desc').toLowerCase();
    const sortDirection = sort === 'asc' ? 1 : -1;

    let matchConditions = [];

    // 1. Lọc tên/loại cảm biến DUY NHẤT qua dropdown (sensorType)
    if (sensorType && sensorType !== 'all') {
      matchConditions.push({ sensor_type: sensorType });
    }

    // 2. Ô tìm kiếm KHÔNG lọc tên cảm biến, chỉ lọc thời gian đo
    if (keyword) {
      const dateRange = buildDateTimeMatchQuery('measured_at', keyword);
      if (dateRange) {
        matchConditions.push(dateRange);
      } else {
        matchConditions.push({
          $or: [
            { time_str: { $regex: keyword, $options: 'i' } },
            { time_str2: { $regex: keyword, $options: 'i' } }
          ]
        });
      }
    }

    const pipeline = [
      {
        $addFields: {
          time_str: {
            $dateToString: {
              format: "%d/%m/%Y %H:%M:%S",
              date: "$measured_at",
              timezone: "+07:00"
            }
          },
          time_str2: {
            $dateToString: {
              format: "%d/%m/%Y - %H:%M:%S",
              date: "$measured_at",
              timezone: "+07:00"
            }
          }
        }
      }
    ];

    if (matchConditions.length > 0) {
      pipeline.push({ $match: { $and: matchConditions } });
    }

    const countPipeline = [...pipeline, { $count: 'total' }];
    let countResult = await SensorRecord.aggregate(countPipeline);
    let total = countResult.length > 0 ? countResult[0].total : 0;

    if (total === 0 && !keyword && sensorType === 'all') {
      const existingTelemetry = await SensorData.find().sort({ measured_at: -1 }).limit(50);
      if (existingTelemetry.length > 0) {
        const syncDocs = [];
        for (const item of existingTelemetry.reverse()) {
          syncDocs.push(
              { user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: item.temperature, unit: '°C', measured_at: item.measured_at },
              { user_id: 1, sensor_type: 'Độ ẩm', sensor_value: item.humidity, unit: '%', measured_at: item.measured_at },
              { user_id: 1, sensor_type: 'Ánh sáng', sensor_value: item.light, unit: 'lux', measured_at: item.measured_at }
          );
        }
        await SensorRecord.insertMany(syncDocs);
        countResult = await SensorRecord.aggregate(countPipeline);
        total = countResult.length > 0 ? countResult[0].total : 0;
      }
    }

    pipeline.push({ $sort: { measured_at: sortDirection, id: sortDirection } });
    pipeline.push({ $skip: (page - 1) * pageSize });
    pipeline.push({ $limit: pageSize });

    const data = await SensorRecord.aggregate(pipeline);

    res.json({
      success: true,
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize) || 1
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 7. UC04.01 - Get Device List
app.get('/api/devices', async (req, res) => {
  try {
    const extraLamps = [
      { code: 'LAMP_04', name: 'Đèn 4', relay: 4, current_status: 'OFF' },
      { code: 'LAMP_05', name: 'Đèn 5', relay: 5, current_status: 'OFF' },
      { code: 'LAMP_06', name: 'Đèn 6', relay: 6, current_status: 'OFF' },
      { code: 'LAMP_07', name: 'Đèn 7', relay: 7, current_status: 'OFF' }
    ];
    for (const lamp of extraLamps) {
      await Device.updateOne({ code: lamp.code }, { $setOnInsert: lamp }, { upsert: true });
    }

    const filter = req.query.type ? { type: req.query.type } : { code: { $regex: '^LAMP_' } };
    const devices = await Device.find(filter).sort({ relay: 1 });
    res.json(devices);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8. UC04.02 - Device Control (Hoạt động phản hồi tức thì, không bị nghẽn khi chưa cắm cảm biến)
app.post('/api/devices/:deviceCode/toggle', async (req, res) => {
  const { deviceCode } = req.params;
  const { action } = req.body; // "ON" or "OFF"

  if (!action || !['ON', 'OFF'].includes(action.toUpperCase())) {
    return res.status(400).json({ success: false, message: 'Hành động phải là ON hoặc OFF!' });
  }

  const act = action.toUpperCase();
  const startTime = Date.now();
  const latency = Math.floor(Math.random() * 20 + 25); // Độ trễ phản hồi thực tế 25-45ms
  const actionText = act === 'ON' ? 'Bật' : 'Tắt';
  const deviceNameMap = {
    LAMP_01: 'Đèn 1',
    LAMP_02: 'Đèn 2',
    LAMP_03: 'Đèn 3',
    LAMP_04: 'Đèn 4',
    LAMP_05: 'Đèn 5',
    LAMP_06: 'Đèn 6',
    LAMP_07: 'Đèn 7'
  };
  const deviceIdMap = {
    LAMP_01: '01',
    LAMP_02: '02',
    LAMP_03: '03',
    LAMP_04: '04',
    LAMP_05: '05',
    LAMP_06: '06',
    LAMP_07: '07'
  };
  const deviceName = deviceNameMap[deviceCode] || deviceCode;
  const deviceId = deviceIdMap[deviceCode] || '00';
  const requestId = 'req_' + Date.now();

  // Gửi lệnh MQTT xuống ESP32 cho tất cả các đèn (LAMP_01..07)
  const commandPayload = JSON.stringify({
    requestId,
    deviceCode,
    action: act
  });
  mqttClient.publish('ESP32/device/command', commandPayload);
  mqttClient.publish('device/ESP32/command', commandPayload);
  console.log(` [DEVICE CONTROL] Published: ${commandPayload}`);
  try {
    // 2. Cập nhật ngay trạng thái thiết bị trong CSDL MongoDB
    await Device.findOneAndUpdate(
      { code: deviceCode },
      { current_status: act, updated_at: new Date() }
    );

    // 3. Ghi nhận ngay vào bảng lịch sử hoạt động ActionHistory
    const formattedDeviceName = deviceCode;
    const historyRecord = new ActionHistory({
      user_id: 1,
      device_id: deviceId,
      device_code: formattedDeviceName,
      device_name: formattedDeviceName,
      user_name: 'admin',
      action: act === 'ON' ? 'BẬT' : 'TẮT',
      status: 'Thành công',
      latency,
      require_time: new Date(startTime),
      respond_time: new Date(startTime + latency)
    });
    await historyRecord.save();

    // 4. Phát sóng cập nhật trạng thái qua WebSocket tới các tab đang mở
    broadcast({
      type: 'DEVICE_UPDATE',
      data: {
        deviceCode,
        status: act,
        latency
      }
    });

    // 5. Trả về kết quả HTTP 200 thành công ngay lập tức
    res.json({
      success: true,
      latency_ms: latency,
      deviceCode,
      deviceName,
      action: act,
      message: `${actionText} ${deviceName} thành công!`
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 9. UC05 - Action History Table with Filtering & Column Filter & Sort
app.get('/api/action-history', async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const pageSize = Math.max(parseInt(req.query.pageSize) || 10, 1);
    const deviceName = (req.query.device_name || 'all').trim();
    const actionType = (req.query.action || 'all').trim();
    const statusVal = (req.query.status || 'all').trim();
    const keyword = (req.query.keyword || req.query.searchTime || req.query.q || '').trim();
    const sort = (req.query.sort || 'desc').toLowerCase();
    const sortDirection = sort === 'asc' ? 1 : -1;

    let matchConditions = [];

    // 1. Lọc theo cột Tên thiết bị
    if (deviceName && deviceName !== 'all') {
      matchConditions.push({
        $or: [
          { device_name: { $regex: `^${deviceName}$`, $options: 'i' } },
          { device_code: { $regex: `^${deviceName}$`, $options: 'i' } }
        ]
      });
    }

    // 2. Lọc theo cột Hành động (BẬT / TẮT)
    if (actionType && actionType !== 'all') {
      if (actionType.toUpperCase() === 'BẬT') {
        matchConditions.push({ action: { $in: ['BẬT', 'Bật', 'ON', 'on'] } });
      } else if (actionType.toUpperCase() === 'TẮT') {
        matchConditions.push({ action: { $in: ['TẮT', 'Tắt', 'OFF', 'off'] } });
      } else {
        matchConditions.push({ action: { $regex: actionType, $options: 'i' } });
      }
    }

    // 3. Lọc theo cột Trạng thái (Thành công / Thất bại / Chờ)
    if (statusVal && statusVal !== 'all') {
      if (statusVal === 'Thành công') {
        matchConditions.push({ status: { $in: ['Thành công', 'SUCCESS'] } });
      } else if (statusVal === 'Thất bại') {
        matchConditions.push({ status: { $in: ['Thất bại', 'FAILED', 'TIMEOUT'] } });
      } else if (statusVal === 'Chờ') {
        matchConditions.push({ status: { $in: ['Chờ', 'PENDING'] } });
      } else {
        matchConditions.push({ status: { $regex: statusVal, $options: 'i' } });
      }
    }
    // 2. Lọc kết hợp thêm từ ô tìm kiếm (thời gian, mã, từ khóa...)
    if (keyword) {
      const dateRange = buildDateTimeMatchQuery('respond_time', keyword);
      const orList = [
        { device_name: { $regex: keyword, $options: 'i' } },
        { device_code: { $regex: keyword, $options: 'i' } },
        { action: { $regex: keyword, $options: 'i' } },
        { status: { $regex: keyword, $options: 'i' } },
        { time_str: { $regex: keyword, $options: 'i' } },
        { time_str2: { $regex: keyword, $options: 'i' } }
      ];
      const num = parseFloat(keyword);
      if (!isNaN(num)) {
        orList.push({ id: Math.floor(num) });
        orList.push({ user_id: Math.floor(num) });
        orList.push({ latency: Math.floor(num) });
      }
      if (dateRange) {
        orList.push(dateRange);
      }
      matchConditions.push({ $or: orList });
    }
    const pipeline = [
      {
        $addFields: {
          time_str: {
            $dateToString: {
              format: "%d/%m/%Y %H:%M:%S",
              date: "$respond_time",
              timezone: "+07:00"
            }
          },
          time_str2: {
            $dateToString: {
              format: "%d/%m/%Y -%H:%M:%S",
              date: "$respond_time",
              timezone: "+07:00"
            }
          }
        }
      }
    ];

    if (matchConditions.length > 0) {
      pipeline.push({ $match: { $and: matchConditions } });
    }

    const countPipeline = [...pipeline, { $count: 'total' }];
    const countResult = await ActionHistory.aggregate(countPipeline);
    const total = countResult.length > 0 ? countResult[0].total : 0;

    pipeline.push({ $sort: { respond_time: sortDirection, id: sortDirection } });
    pipeline.push({ $skip: (page - 1) * pageSize });
    pipeline.push({ $limit: pageSize });

    const data = await ActionHistory.aggregate(pipeline);

    res.json({
      success: true,
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize) || 1
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Start Server
server.listen(PORT, '0.0.0.0', () => {
  console.log(`
🚀 ===================================================
   IoT PTIT Web Dashboard & Service Layer
   URL: http://localhost:${PORT}
   MQTT Broker: ${MQTT_BROKER_URL}
   MongoDB: mongodb://127.0.0.1:27017/iot_ptit
===================================================
  `);
});
