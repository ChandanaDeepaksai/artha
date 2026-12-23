// Places in résumés and job posts: Indian cities (with their old and new names), nearby areas and the countries jobs name.
import { norm, uniq } from './text.js';

// [canonical, area, aliases]. Two places in the same area count as the same commute.
const P = [
  ['Bengaluru', 'Bengaluru', ['bengaluru', 'bangalore', 'blr', 'whitefield', 'electronic city', 'koramangala']], ['Hyderabad', 'Hyderabad', ['hyderabad', 'hyd', 'secunderabad', 'gachibowli', 'hitech city', 'hitec city', 'madhapur']],
  ['Chennai', 'Chennai', ['chennai', 'madras']], ['Pune', 'Pune', ['pune', 'hinjewadi', 'pimpri chinchwad']],
  ['Mumbai', 'Mumbai', ['mumbai', 'bombay', 'andheri', 'powai', 'bkc']], ['Navi Mumbai', 'Mumbai', ['navi mumbai']], ['Thane', 'Mumbai', ['thane']],
  ['Delhi', 'Delhi NCR', ['delhi', 'new delhi', 'delhi ncr', 'ncr']], ['Gurugram', 'Delhi NCR', ['gurugram', 'gurgaon', 'gurugaon']], ['Noida', 'Delhi NCR', ['noida', 'greater noida']], ['Ghaziabad', 'Delhi NCR', ['ghaziabad']], ['Faridabad', 'Delhi NCR', ['faridabad']],
  ['Kolkata', 'Kolkata', ['kolkata', 'calcutta', 'salt lake']], ['Ahmedabad', 'Ahmedabad', ['ahmedabad', 'gandhinagar', 'gift city']], ['Jaipur', 'Jaipur', ['jaipur']], ['Chandigarh', 'Chandigarh', ['chandigarh', 'mohali', 'panchkula']],
  ['Kochi', 'Kochi', ['kochi', 'cochin', 'ernakulam']], ['Thiruvananthapuram', 'Thiruvananthapuram', ['thiruvananthapuram', 'trivandrum']], ['Coimbatore', 'Coimbatore', ['coimbatore']], ['Indore', 'Indore', ['indore']], ['Bhopal', 'Bhopal', ['bhopal']],
  ['Lucknow', 'Lucknow', ['lucknow']], ['Kanpur', 'Kanpur', ['kanpur']], ['Nagpur', 'Nagpur', ['nagpur']], ['Visakhapatnam', 'Visakhapatnam', ['visakhapatnam', 'vizag']], ['Vijayawada', 'Vijayawada', ['vijayawada', 'amaravati']], ['Tirupati', 'Tirupati', ['tirupati']],
  ['Mysuru', 'Mysuru', ['mysuru', 'mysore']], ['Mangaluru', 'Mangaluru', ['mangaluru', 'mangalore']], ['Hubballi', 'Hubballi', ['hubballi', 'hubli']], ['Bhubaneswar', 'Bhubaneswar', ['bhubaneswar', 'bhubaneshwar']], ['Surat', 'Surat', ['surat']], ['Vadodara', 'Vadodara', ['vadodara', 'baroda']],
  ['Patna', 'Patna', ['patna']], ['Ranchi', 'Ranchi', ['ranchi']], ['Guwahati', 'Guwahati', ['guwahati']], ['Goa', 'Goa', ['goa', 'panaji']], ['Dehradun', 'Dehradun', ['dehradun']], ['Nashik', 'Nashik', ['nashik']], ['Madurai', 'Madurai', ['madurai']], ['Warangal', 'Warangal', ['warangal']],
];
const COUNTRIES = [
  ['United States', ['united states', 'usa', 'u s a', 'united states of america', 'new york', 'san francisco', 'california', 'seattle', 'texas', 'austin', 'boston', 'chicago', 'bay area']], ['United Kingdom', ['united kingdom', 'uk', 'london', 'england', 'manchester']],
  ['Canada', ['canada', 'toronto', 'vancouver', 'ontario']], ['Singapore', ['singapore']], ['UAE', ['uae', 'united arab emirates', 'dubai', 'abu dhabi']], ['Germany', ['germany', 'berlin', 'munich', 'hamburg', 'frankfurt']], ['Netherlands', ['netherlands', 'amsterdam']],
  ['Ireland', ['ireland', 'dublin']], ['Australia', ['australia', 'sydney', 'melbourne']], ['France', ['france', 'paris']], ['Spain', ['spain', 'madrid', 'barcelona']], ['Poland', ['poland', 'warsaw', 'krakow']], ['Japan', ['japan', 'tokyo']], ['Malaysia', ['malaysia', 'kuala lumpur']], ['Philippines', ['philippines', 'manila']],
];
const CITY = new Map(P.flatMap(([name, area, aliases]) => aliases.map((a) => [a, { name, area, country: 'India' }])));
const COUNTRY = new Map(COUNTRIES.flatMap(([name, aliases]) => aliases.map((a) => [a, name])));
const cityRe = new RegExp(`\\b(?:${[...CITY.keys()].sort((a, b) => b.length - a.length).join('|')})\\b`, 'g');
const countryRe = new RegExp(`\\b(?:${[...COUNTRY.keys()].sort((a, b) => b.length - a.length).join('|')}|india|pan india)\\b`, 'g');

const plain = (s) => norm(s);

/** Indian cities named in a text (canonical names, in order). */
export const citiesIn = (text) => uniq([...plain(text).matchAll(cityRe)].map((m) => CITY.get(m[0]).name));

/** Countries named in a text ("India" is added when an Indian city is named). */
export function countriesIn(text) {
  const t = plain(text);
  const out = [...t.matchAll(countryRe)].map((m) => COUNTRY.get(m[0]) || 'India');
  if (!out.includes('India') && citiesIn(text).length) out.push('India');
  return uniq(out);
}

export const areaOf = (city) => (CITY.get(plain(city)) || {}).area || null;

/** Same commuting area: "Gurgaon" and "Noida", "Bangalore" and "Bengaluru". */
export function sameArea(a, b) {
  const x = areaOf(a);
  const y = areaOf(b);
  return x && y ? x === y : plain(a) === plain(b) && !!plain(a);
}

export const CITY_NAMES = P.map((x) => x[0]);
