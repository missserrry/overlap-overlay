// Разбор сессионного YAML iRacing. Имена пилотов и команд в нём не экранированы
// (двоеточия, кавычки, ведущие нули в номерах), поэтому такие значения сначала берём в кавычки.
const yaml = require('js-yaml');

const STRING_KEYS = [
  'UserName', 'TeamName', 'AbbrevName', 'Initials', 'DriverName', 'CarNumber',
  'CarScreenName', 'CarScreenNameShort', 'CarClassShortName', 'CarDesignStr',
  'HelmetDesignStr', 'SuitDesignStr', 'CarSponsor_1', 'CarSponsor_2', 'ClubName',
  'DivisionName', 'TrackDisplayName', 'TrackDisplayShortName', 'TrackConfigName',
  'TrackCity', 'TrackCountry', 'SeriesName', 'LicString',
];
const KEY_RE = new RegExp(`^(\\s*(?:- )?)(${STRING_KEYS.join('|')}): (.*)$`, 'gm');

// Decode the iRacing session string once for both live and IBT. 2027 S1 emits
// proper UTF-8 YAML by default; legacy sessions/files can still use byte strings.
// Reject malformed UTF-8 before falling back, rather than producing replacement
// characters in a legacy Latin/Windows name. Stop at the SDK NUL terminator.
function decodeSessionBytes(bytes) {
  const b = Buffer.from(bytes);
  const end = b.indexOf(0);
  const raw = end < 0 ? b : b.subarray(0, end);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { return new TextDecoder('windows-1252').decode(raw); }
}

function sanitize(raw) {
  return raw.replace(KEY_RE, (_, indent, key, value) => {
    let v = value.trim();
    // In current SDK versions quoted values are already valid YAML. Respect
    // escaping and quotes instead of converting them into literal backslashes.
    if (v.startsWith('"') || v.startsWith("'")) {
      try {
        const parsed = yaml.load('v: ' + v, { json: true });
        if (typeof parsed?.v === 'string') return `${indent}${key}: ${v}`;
      } catch { /* malformed legacy quoted value: quote it as a literal */ }
      if (v.length > 1 && v.endsWith(v[0])) v = v.slice(1, -1);
    }
    // Older YAML contains unquoted names/teams and leading zero car numbers.
    // Preserve those fields as strings even if YAML would infer a number.
    v = v.replace(/'/g, "''");
    return `${indent}${key}: '${v}'`;
  });
}

function parseSessionInfo(raw) {
  if (!raw) return null;
  try {
    return yaml.load(sanitize(raw), { json: true });
  } catch (e) {
    console.warn('[sessionInfo] YAML parse failed:', e.message);
    return null;
  }
}

module.exports = { parseSessionInfo, sanitize, decodeSessionBytes };
