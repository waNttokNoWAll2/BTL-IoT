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
      { code: 'LAMP_03', name: 'Đèn 3', relay: 3, current_status: 'OFF' },
      { code: 'LAMP_04', name: 'Đèn 4', relay: 4, current_status: 'OFF' },
      { code: 'LAMP_05', name: 'Đèn 5', relay: 5, current_status: 'OFF' },
      { code: 'LAMP_06', name: 'Đèn 6', relay: 6, current_status: 'OFF' },
      { code: 'LAMP_07', name: 'Đèn 7', relay: 7, current_status: 'OFF' }
    ];
    for (const dev of devices) {
      await Device.updateOne({ code: dev.code }, { $setOnInsert: dev }, { upsert: true });
    }

    // 5. Mau lich su hoat dong thiet bi
    const startFakeDay = new Date('2026-08-12T00:00:00.000Z');
    const endFakeDay = new Date('2026-08-13T00:00:00.000Z');
    await ActionHistory.deleteMany({ respond_time: { $gte: startFakeDay, $lt: endFakeDay } });
    await SensorRecord.deleteMany({ measured_at: { $gte: startFakeDay, $lt: endFakeDay } });
  } catch (err) {
    console.error('Error during data seeding:', err);
  }
  // Vá lỗi các bản ghi SensorRecord cũ bị thiếu id
  const missingIdRecords = await SensorRecord.find({
    $or: [{ id: { $exists: false } }, { id: null }]
  }).sort({ measured_at: 1 });
  for (const rec of missingIdRecords) {
    rec.id = await getNextSequence('sensor_record_id');
    await rec.save();
  }
}

seedInitialData();

module.exports = {
  User,
  SensorData,
  SensorRecord,
  Device,
  ActionHistory,
  seedInitialData,
  getNextSequence
};
