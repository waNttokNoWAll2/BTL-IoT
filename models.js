const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/iot_ptit';

mongoose.connect(MONGODB_URI)
  .then(() => console.log('Connected to MongoDB successfully (iot_ptit)'))
  .catch(err => console.error('MongoDB Connection Error:', err));

// Tu dong tang thu tu
const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 }
});
const Counter = mongoose.model('Counter', counterSchema);

async function getNextSequence(sequenceName) {
  const sequenceDocument = await Counter.findByIdAndUpdate(
    sequenceName,
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );
  return sequenceDocument.seq;
}

// csdl nguoi dung
const userSchema = new mongoose.Schema({
  user_name: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  full_name: { type: String, default: 'Nguyễn Ngọc Minh' },
  student_code: { type: String, default: 'B23DCAT197' },
  class_code: { type: String, default: 'D23CQAT00-B' },
  role: { type: String, default: 'admin' },
  created_at: { type: Date, default: Date.now },
  updated_at: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

//csdl cam bien
const sensorDataSchema = new mongoose.Schema({
  id: { type: Number, index: true },
  device_id: { type: String, default: 'ESP32' },
  temperature: { type: Number, required: true },
  humidity: { type: Number, required: true },
  light: { type: Number, required: true },
  measured_at: { type: Date, default: Date.now, index: true },
  created_at: { type: Date, default: Date.now }
});
sensorDataSchema.pre('save', async function () {
  if (this.isNew && !this.id) {
    this.id = await getNextSequence('sensor_data_id');
  }
});
const SensorData = mongoose.model('SensorData', sensorDataSchema);

// csdl thiet bi dien
const deviceSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  type: { type: String, default: 'light' },
  relay: { type: Number, default: 1 },
  current_status: { type: String, default: 'OFF' }, // 'ON' / 'OFF'
  is_connected: { type: Boolean, default: true },
  is_active: { type: Boolean, default: true },
  created_at: { type: Date, default: Date.now },
  updated_at: { type: Date, default: Date.now }
});
const Device = mongoose.model('Device', deviceSchema);

// csdl lich su hoat dong
const actionHistorySchema = new mongoose.Schema({
  id: { type: Number, index: true },
  user_id: { type: Number, default: 1 },
  device_id: { type: String, default: '01' },
  device_code: { type: String, required: true },
  device_name: { type: String, default: 'LAMP_01' },
  user_name: { type: String, default: 'admin' },
  action: { type: String, required: true }, // 'BẬT' or 'TẮT'
  status: { type: String, default: 'Thành công' }, // 'Thành công', 'Thất bại', 'Chờ'
  require_time: { type: Date, default: Date.now, index: true },
  respond_time: { type: Date, default: Date.now, index: true },
  latency: { type: Number, default: null }, // in ms
  created_at: { type: Date, default: Date.now }
});
actionHistorySchema.pre('save', async function () {
  if (this.isNew && !this.id) {
    this.id = await getNextSequence('action_history_id');
  }
});
const ActionHistory = mongoose.model('ActionHistory', actionHistorySchema);

// csdl ban ghi gia tri cam bien
const sensorRecordSchema = new mongoose.Schema({
  id: { type: Number, index: true },
  user_id: { type: Number, default: 1 },
  sensor_type: { type: String, required: true, index: true }, // 'Nhiệt độ', 'Độ ẩm', 'Ánh sáng'
  sensor_value: { type: Number, required: true },
  unit: { type: String, default: '' }, // '°C', '%', 'lux'
  measured_at: { type: Date, default: Date.now, index: true },
  created_at: { type: Date, default: Date.now }
});
sensorRecordSchema.pre('save', async function () {
  if (this.isNew && !this.id) {
    this.id = await getNextSequence('sensor_record_id');
  }
});
const SensorRecord = mongoose.model('SensorRecord', sensorRecordSchema);

// hien csdl tren frontend
async function seedInitialData() {
  try {
    // 1. Nguoi dung admin co moi quyen
    const existingUser = await User.findOne({ user_name: 'admin' });
    if (!existingUser) {
      const hashedPassword = await bcrypt.hash('admin12@', 10);
      await User.create({
        user_name: 'admin',
        password: hashedPassword,
        full_name: 'Nguyễn Ngọc Minh',
        student_code: 'B23DCAT197',
        class_code: 'D23CQAT00-B',
        role: 'admin'
      });
      console.log('Seeded default user: admin / admin12@');
    }

    // 2. Cac thiet bi dien
    const devices = [
      { code: 'LAMP_01', name: 'Đèn 1', relay: 1, current_status: 'OFF' },
      { code: 'LAMP_02', name: 'Đèn 2', relay: 2, current_status: 'OFF' },
      { code: 'LAMP_03', name: 'Đèn 3', relay: 3, current_status: 'OFF' }
    ];
    for (const dev of devices) {
      const exists = await Device.findOne({ code: dev.code });
      if (!exists) {
        await Device.create(dev);
        console.log(`Seeded device: ${dev.code} (${dev.name})`);
      }
    }

    // 3. Du lieu cam bien mau neu chua ket noi that
    const sensorCount = await SensorData.countDocuments();
    if (sensorCount === 0) {
      const now = Date.now();
      const sampleReadings = [];
      for (let i = 20; i >= 1; i--) {
        sampleReadings.push({
          id: 21 - i,
          device_id: 'ESP32',
          temperature: +(24.5 + Math.random() * 2.5).toFixed(1),
          humidity: +(57.0 + Math.random() * 4.0).toFixed(1),
          light: Math.round(500 + Math.random() * 150),
          measured_at: new Date(now - i * 3000)
        });
      }
      await SensorData.insertMany(sampleReadings);
      await Counter.findByIdAndUpdate('sensor_data_id', { seq: 20 }, { upsert: true });
    }

    // 4. Mau du lieu lich su cam bien neu trong
    const recordCount = await SensorRecord.countDocuments();
    if (recordCount === 0) {
      // Top 10 rows matching exact screenshot in UI
      const baseDate = new Date('2026-08-12T08:00:18');
      const top10 = [
        { id: 10, user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: 32, unit: '°C', measured_at: new Date('2026-08-12T08:00:18') },
        { id: 9,  user_id: 1, sensor_type: 'Độ ẩm',   sensor_value: 60, unit: '%',  measured_at: new Date('2026-08-12T08:00:16') },
        { id: 8,  user_id: 1, sensor_type: 'Ánh sáng',sensor_value: 395,unit: 'lux',measured_at: new Date('2026-08-12T08:00:14') },
        { id: 7,  user_id: 1, sensor_type: 'Ánh sáng',sensor_value: 407,unit: 'lux',measured_at: new Date('2026-08-12T08:00:12') },
        { id: 6,  user_id: 1, sensor_type: 'Độ ẩm',   sensor_value: 58, unit: '%',  measured_at: new Date('2026-08-12T08:00:10') },
        { id: 5,  user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: 30, unit: '°C', measured_at: new Date('2026-08-12T08:00:08') },
        { id: 4,  user_id: 1, sensor_type: 'Độ ẩm',   sensor_value: 77, unit: '%',  measured_at: new Date('2026-08-12T08:00:06') },
        { id: 3,  user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: 31, unit: '°C', measured_at: new Date('2026-08-12T08:00:04') },
        { id: 2,  user_id: 1, sensor_type: 'Nhiệt độ', sensor_value: 29, unit: '°C', measured_at: new Date('2026-08-12T08:00:02') },
        { id: 1,  user_id: 1, sensor_type: 'Ánh sáng',sensor_value: 512,unit: 'lux',measured_at: new Date('2026-08-12T08:00:00') }
      ];

      // Remaining 40 rows (IDs 11 to 50) with earlier timestamps so total is exactly 50
      const remaining40 = [];
      const types = [
        { type: 'Nhiệt độ', unit: '°C', min: 25, max: 34 },
        { type: 'Độ ẩm', unit: '%', min: 55, max: 80 },
        { type: 'Ánh sáng', unit: 'lux', min: 380, max: 650 }
      ];
      for (let i = 11; i <= 50; i++) {
        const t = types[i % 3];
        const val = t.type === 'Ánh sáng' 
          ? Math.floor(t.min + Math.random() * (t.max - t.min))
          : Math.floor((t.min + Math.random() * (t.max - t.min)));
        remaining40.push({
          id: i,
          user_id: 1,
          sensor_type: t.type,
          sensor_value: val,
          unit: t.unit,
          measured_at: new Date(new Date('2026-08-12T07:59:58').getTime() - (i - 11) * 2000)
        });
      }

      await SensorRecord.insertMany([...top10, ...remaining40]);
      await Counter.findByIdAndUpdate('sensor_record_id', { seq: 50 }, { upsert: true });
    }

    // 5. Mau lich su hoat dong thiet bi
    const historyCount = await ActionHistory.countDocuments();
    if (historyCount === 0 || historyCount !== 10) {
      if (historyCount > 0) {
        await ActionHistory.deleteMany({});
      }
      const sampleHistory = [
        { id: 10, user_id: 1, device_id: '01', device_code: 'LAMP_01', device_name: 'LAMP_01', user_name: 'admin', action: 'TẮT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T21:12:03.700'), respond_time: new Date('2026-08-12T21:12:04') },
        { id: 9,  user_id: 1, device_id: '03', device_code: 'LAMP_03', device_name: 'LAMP_03', user_name: 'admin', action: 'BẬT', status: 'Thất bại',   latency: null, require_time: new Date('2026-08-12T19:13:30'), respond_time: new Date('2026-08-12T19:13:33') },
        { id: 8,  user_id: 1, device_id: '02', device_code: 'LAMP_02', device_name: 'LAMP_02', user_name: 'admin', action: 'BẬT', status: 'Chờ',        latency: 700, require_time: new Date('2026-08-12T17:20:54.300'), respond_time: new Date('2026-08-12T17:20:55') },
        { id: 7,  user_id: 1, device_id: '03', device_code: 'LAMP_03', device_name: 'LAMP_03', user_name: 'admin', action: 'BẬT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T15:08:16.700'), respond_time: new Date('2026-08-12T15:08:17') },
        { id: 6,  user_id: 1, device_id: '03', device_code: 'LAMP_03', device_name: 'LAMP_03', user_name: 'admin', action: 'TẮT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T14:57:00.700'), respond_time: new Date('2026-08-12T14:57:01') },
        { id: 5,  user_id: 1, device_id: '01', device_code: 'LAMP_01', device_name: 'LAMP_01', user_name: 'admin', action: 'BẬT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T13:00:58.700'), respond_time: new Date('2026-08-12T13:00:59') },
        { id: 4,  user_id: 1, device_id: '02', device_code: 'LAMP_02', device_name: 'LAMP_02', user_name: 'admin', action: 'TẮT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T12:37:39.700'), respond_time: new Date('2026-08-12T12:37:40') },
        { id: 3,  user_id: 1, device_id: '02', device_code: 'LAMP_02', device_name: 'LAMP_02', user_name: 'admin', action: 'BẬT', status: 'Thất bại',   latency: null, require_time: new Date('2026-08-12T11:06:43'), respond_time: new Date('2026-08-12T11:06:46') },
        { id: 2,  user_id: 1, device_id: '01', device_code: 'LAMP_01', device_name: 'LAMP_01', user_name: 'admin', action: 'BẬT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T09:41:51.700'), respond_time: new Date('2026-08-12T09:41:52') },
        { id: 1,  user_id: 1, device_id: '03', device_code: 'LAMP_03', device_name: 'LAMP_03', user_name: 'admin', action: 'BẬT', status: 'Thành công', latency: 300, require_time: new Date('2026-08-12T07:12:17.700'), respond_time: new Date('2026-08-12T07:12:18') }
      ];
      await ActionHistory.insertMany(sampleHistory);
      await Counter.findByIdAndUpdate('action_history_id', { seq: 10 }, { upsert: true });
    }
  } catch (err) {
    console.error('Error during data seeding:', err);
  }
}

seedInitialData();

module.exports = {
  User,
  SensorData,
  SensorRecord,
  Device,
  ActionHistory,
  seedInitialData
};
