// Cleans a skills list from a form: accepts an array or "a, b, c",
// trims, drops blanks, removes case-insensitive duplicates.
// The slot finder matches skills by name (case-insensitive) against
// operation names and part categories, so spelling matters.
const MAX_SKILLS = 30;
const MAX_SKILL_LENGTH = 60;

const normalizeSkills = (input) => {
  if (input === undefined || input === null) return [];

  const raw = Array.isArray(input) ? input : String(input).split(",");
  const seen = new Set();
  const skills = [];

  for (const value of raw) {
    if (typeof value !== "string") continue;
    const skill = value.trim().replace(/\s+/g, " ");
    if (!skill) continue;
    if (skill.length > MAX_SKILL_LENGTH) {
      const error = new Error(`Skill "${skill.slice(0, 20)}..." is too long`);
      error.statusCode = 400;
      throw error;
    }
    const key = skill.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(skill);
  }

  if (skills.length > MAX_SKILLS) {
    const error = new Error(`A technician can have at most ${MAX_SKILLS} skills`);
    error.statusCode = 400;
    throw error;
  }

  return skills;
};

module.exports = { normalizeSkills };
