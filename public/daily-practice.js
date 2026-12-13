// Local progress guides topic coverage; it is not an estimate of exam ability.
export function createDailyPractice(scenarios, storage, now = () => new Date()) {
  let progress;
  try { progress = JSON.parse(storage.getItem('schwatz-practice') || '{}'); } catch {}
  if (!progress || typeof progress !== 'object' || Array.isArray(progress)) progress = {};
  if (!progress.records || typeof progress.records !== 'object') progress.records = {};
  const levels = [...new Set(scenarios.flatMap(s => s.levels))].sort();
  let level = levels.includes(progress.level) ? progress.level : levels.includes('A2.1') ? 'A2.1' : levels[0];
  function save() { try { storage.setItem('schwatz-practice', JSON.stringify(progress)); } catch {} }
  function choose(next = false) {
    const date = now();
    const day = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const pool = scenarios.filter(s => s.levels.includes(level));
    const previous = progress.current?.[level];
    if (!next && previous?.day === day && pool.some(s => s.id === previous.id)) return previous.id;
    // Prefer skills with less practice, then unseen/less practised topics and older attempts.
    const count = s => Math.max(0, Number(progress.records[s.id]?.count) || 0);
    const skillCount = skill => {
      const items = pool.filter(s => s.skill === skill);
      return items.reduce((total, s) => total + count(s), 0) / items.length;
    };
    const candidates = pool.filter(s => pool.length === 1 || s.id !== previous?.id);
    const offset = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
    candidates.sort((a, b) => skillCount(a.skill) - skillCount(b.skill) || count(a) - count(b) ||
      (Number(progress.records[a.id]?.last) || 0) - (Number(progress.records[b.id]?.last) || 0) ||
      ((pool.indexOf(a) + offset) % pool.length) - ((pool.indexOf(b) + offset) % pool.length));
    const id = candidates[0]?.id;
    progress.current = { ...progress.current, [level]: { day, id } }; save(); return id;
  }
  function random(currentId = null, rng = Math.random) {
    const date = now();
    const day = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const pool = scenarios.filter(s => s.levels.includes(level));
    const exclude = currentId || progress.current?.[level]?.id;
    const candidates = pool.filter(s => pool.length === 1 || s.id !== exclude);
    const index = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
    const id = candidates[Math.max(0, index)]?.id;
    progress.current = { ...progress.current, [level]: { day, id } }; save(); return id;
  }
  return {
    levels, get level() { return level; },
    poolSize() { return scenarios.filter(s => s.levels.includes(level)).length; },
    setLevel(value) { if (levels.includes(value)) level = value; progress.level = level; save(); return choose(); },
    choose,
    random,
    complete(id, replies) {
      if (replies < 1 || !scenarios.some(s => s.id === id)) return;
      const count = Math.max(0, Number(progress.records[id]?.count) || 0);
      progress.records[id] = { count: count + 1, last: now().getTime() }; save();
    },
  };
}
