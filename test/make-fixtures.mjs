import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'fixtures');
mkdirSync(out, { recursive: true });
const write = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 2));

const cities = ['杭州', '成都', '南京', '武汉', '西安', '苏州', '长沙', '厦门'];
const levels = ['普通', '黄金', '铂金'];
const tagsPool = [['加急'], ['礼盒', '易碎'], [], ['冷链'], ['加急', '冷链'], ['礼盒']];
const names = ['林青', '周岸', '陈知夏', '沈一舟', '顾南', '何田田', '许辰', '苏晚', '江屿', '白露'];

const orders = [];
for (let i = 1; i <= 40; i++) {
  const c = cities[i % cities.length];
  const n = names[i % names.length];
  orders.push({
    id: '9007199254740993' + String(i).padStart(2, '0'),
    orderNo: String(100000 + i * 7).padStart(8, '0'),
    customer: { name: n + (i % 3 ? '' : String(i)), phone: '138' + String(10000000 + i * 137).slice(0, 8), level: levels[i % levels.length] },
    amount: Math.round((88.5 + i * 37.25) * 100) / 100,
    quantity: (i % 5) + 1,
    tags: tagsPool[i % tagsPool.length],
    created_at: `2026-12-${String((i % 28) + 1).padStart(2, '0')} ${String(8 + (i % 10)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}:00`,
    address: { city: c, district: c + '市第' + ((i % 6) + 1) + '区', zip: '3100' + String(i % 90 + 10) },
    note: i === 3 ? '=SUM(A1:A2)' : i === 5 ? '加急，优先发货' : i % 4 === 0 ? '+86 转 8001' : ''
  });
}
write('orders.json', orders.map(({ id, ...rest }) => ({ id, ...rest })));

const users = [];
for (let i = 1; i <= 24; i++) {
  users.push({
    uid: 1000 + i,
    nickname: names[i % names.length] + '_' + i,
    active: i % 3 !== 0,
    score: Math.round((60 + i * 1.7) * 10) / 10,
    profile: { city: cities[i % cities.length], tags: [i % 2 ? '新客' : '老客'], vip: i % 5 === 0 },
    last_login: `2026-12-${String((i % 27) + 1).padStart(2, '0')}T10:0${i % 10}:00Z`
  });
}
write('users.json', { code: 0, message: 'ok', data: { list: users, total: 24, page: 1, pageSize: 24 } });

const shops = [];
for (let i = 1; i <= 12; i++) {
  shops.push({ shopId: 'S' + (2000 + i), shopName: `小店 No.${i}`, rating: (3.5 + (i % 5) * 0.3).toFixed(1), open: i % 4 !== 0, location: { city: cities[i % cities.length], lat: 30.2 + i * 0.01, lng: 120.1 + i * 0.01 } });
}
write('shops.json', { result: { page: 1, items: shops } });

write('config.json', { site: { name: '示例商城', theme: 'light' }, features: { search: true, coupon: false, chat: false }, version: 3 });
write('tags.json', ['热销', '新品', '促销', '清仓']);
write('ping.json', { ok: true });
write('error.json', { code: 401, msg: '请先登录', detail: null });
write('empty.json', []);
console.log('fixtures written to', out);
