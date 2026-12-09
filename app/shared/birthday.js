// Birthday + age (Dez 2026). The date comes from party_info.birth_date
// (asked in the cadastro link; students who don't have it are asked on
// their Início). Age is always computed from the date, never stored.
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

// 'YYYY-MM-DD' read as a calendar date (no time zone shift).
function parts(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, mo, d };
}

export function birthdayInfo(v, today = new Date()) {
  const p = parts(v);
  if (!p) return null;
  const ty = today.getFullYear(), tm = today.getMonth() + 1, td = today.getDate();
  const hadThisYear = tm > p.mo || (tm === p.mo && td >= p.d);
  const age = ty - p.y - (hadThisYear ? 0 : 1);
  const isToday = tm === p.mo && td === p.d;
  // Days until the next birthday (0 = today). 29/02 counts as 28/02 off leap years.
  const t0 = new Date(ty, tm - 1, td);
  let next = new Date(ty, p.mo - 1, p.d);
  if (next.getMonth() !== p.mo - 1) next = new Date(ty, p.mo - 1, 28);
  if (next < t0) { next = new Date(ty + 1, p.mo - 1, p.d); if (next.getMonth() !== p.mo - 1) next = new Date(ty + 1, p.mo - 1, 28); }
  const daysUntil = Math.round((next - t0) / 86400e3);
  return {
    age,
    dayMonth: `${p.d} de ${MONTHS[p.mo - 1]}`,
    full: `${String(p.d).padStart(2, '0')}/${String(p.mo).padStart(2, '0')}/${p.y}`,
    isToday,
    daysUntil,
  };
}

// "12 de março · 34 anos", plus "🎉 hoje!" / "em 5 dias" when it's close.
export function birthdayLabel(v) {
  const b = birthdayInfo(v);
  if (!b) return '';
  const soon = b.isToday ? ' · 🎉 hoje!' : b.daysUntil <= 7 ? ` · em ${b.daysUntil} dia${b.daysUntil > 1 ? 's' : ''}` : '';
  return `${b.dayMonth} · ${b.age} anos${soon}`;
}

// Sensible range for a student's birth date (16 to 100 years old).
export function validBirthDate(v) {
  const b = birthdayInfo(v);
  return !!b && b.age >= 16 && b.age <= 100;
}
