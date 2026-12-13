// #37: checks the sale date sent with a warranty check.
// "2024-03-15" -> Date, or null. Must not be in the future or before 1990.
const parseSaleDate = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  if (date > new Date() || date < new Date("1990-01-01")) return undefined;
  return date;
};

module.exports = { parseSaleDate };
