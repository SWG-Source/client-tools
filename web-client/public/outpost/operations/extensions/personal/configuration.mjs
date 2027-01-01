// Only native event consumers may supply live identities, positions, measurements and prices.
export const rules = {
  "M095": {
    "stat": "token",
    "cap": [
      1,
      100000000
    ],
    "slots": "slots",
    "windowSec": [
      1,
      300
    ]
  },
  "M108": {
    "windowSec": [
      1,
      60
    ]
  },
  "M109": {
    "rangeCm": [
      1,
      25600
    ],
    "radiusCm": [
      1,
      2000
    ],
    "riseCm": [
      0,
      5000
    ]
  },
  "M114": {
    "presets": [
      1,
      16
    ],
    "counselorRangeCm": [
      1,
      1600
    ]
  },
  "M133": {
    "station": "object"
  },
  "M148": {
    "maxAgeSec": [
      1,
      1800
    ]
  },
  "M155": {
    "entries": [
      1,
      128
    ]
  },
  "M186": {
    "pageSize": [
      1,
      100
    ],
    "properties": "tokens"
  },
  "M210": {
    "history": [
      1,
      32
    ],
    "radiusCm": [
      1,
      3200
    ]
  },
  "M248": {
    "gatherCm": [
      1,
      1600
    ],
    "maxGuests": [
      1,
      32
    ],
    "building": "object",
    "rooms": "tokens",
    "waypoints": "points",
    "legTimeoutSec": [
      1,
      300
    ]
  },
  "M434": {
    "offerSec": [
      1,
      60
    ],
    "rangeMeters": [
      1,
      100000
    ]
  },
  "M453": {
    "station": "object",
    "useRangeCm": [
      1,
      1600
    ],
    "cameraRadiusCm": [
      1,
      6400
    ],
    "yawLimitDeg": [
      1,
      180
    ],
    "pitchLimitDeg": [
      1,
      89
    ],
    "fieldOfViewDeg": [
      10,
      100
    ],
    "durationSec": [
      1,
      300
    ]
  },
  "M490": {
    "scene": "token",
    "originXCm": [
      -100000000,
      100000000
    ],
    "originZCm": [
      -100000000,
      100000000
    ],
    "cellCm": [
      1,
      10000000
    ],
    "columns": [
      1,
      256
    ],
    "rows": [
      1,
      256
    ],
    "migrateFrom": "migration"
  }
};
const tokens = /^[a-z][a-z0-9_]{0,63}$/;

export function checkPersonal(feature, bytes, binding) {
  const spec = Object.hasOwn(rules,feature) && rules[feature];
  if (!spec) throw Error('Unknown personal operation.');
  const lines = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes).split('\n');
  if (lines.shift() !== 'outpost-personal/1 '+feature+' '+binding.id ||
      lines.pop() !== '' || lines.length !== Object.keys(spec).length)
    throw Error('Use the exact personal policy header, fields in order and a final line feed.');
  const parsed = Object.create(null);
  for (const [name,kind] of Object.entries(spec)) {
    const row = lines.shift(), value = row.slice(name.length+1);
    const invalid = () => {throw Error('Check the signed '+name+' setting for '+feature+'.');};
    if (!row.startsWith(name+'=')) invalid();
    parsed[name]=value;
    if (Array.isArray(kind)) {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || String(n)!==value || n<kind[0] || n>kind[1]) invalid();
    } else if (kind==='token') {
      if (!tokens.test(value)) invalid();
    } else if (kind==='object') {
      if (!/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value)>9223372036854775807n) invalid();
    } else if (kind==='points') {
      const points = value.split(',');
      if (points.length<2 || points.length!==parsed.rooms.split(',').length) invalid();
      for (const anchor of points) {
        const xyz=anchor.split(':');
        if (xyz.length!==3 || xyz.some(n=>!Number.isInteger(Number(n)) || String(Number(n))!==n || Math.abs(Number(n))>100000)) invalid();
      }
    } else if (kind==='migration') {
      if (value!=='none' && !/^[a-f0-9]{64}$/.test(value)) invalid();
    } else {
      const keys=value.split(',');
      if (keys.length>32 || !keys.every(k=>tokens.test(k)) || new Set(keys).size!==keys.length) invalid();
    }
  }
  if (feature==='M490' && parsed.scene!==binding.values.world)
    throw Error('Use the approved world of the chart declaration.');
  return true;
}
