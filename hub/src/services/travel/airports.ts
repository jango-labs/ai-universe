/**
 * Time zones of common airports, so a flight entered as "JFK → LHR" gets the right local times without you naming zones.
 * Not a complete list: anything missing falls back to your home timezone and the Hub says so.
 */
const T: Record<string, string> = {
  // North America
  JFK: 'America/New_York', LGA: 'America/New_York', EWR: 'America/New_York', BOS: 'America/New_York', PHL: 'America/New_York', BWI: 'America/New_York', IAD: 'America/New_York', DCA: 'America/New_York', CLT: 'America/New_York', ATL: 'America/New_York', MIA: 'America/New_York', FLL: 'America/New_York', MCO: 'America/New_York', TPA: 'America/New_York', DTW: 'America/New_York', PIT: 'America/New_York', RDU: 'America/New_York', BUF: 'America/New_York', ALB: 'America/New_York', PWM: 'America/New_York', YYZ: 'America/Toronto', YUL: 'America/Toronto', YOW: 'America/Toronto',
  ORD: 'America/Chicago', MDW: 'America/Chicago', DFW: 'America/Chicago', IAH: 'America/Chicago', HOU: 'America/Chicago', AUS: 'America/Chicago', MSP: 'America/Chicago', STL: 'America/Chicago', MSY: 'America/Chicago', BNA: 'America/Chicago', MCI: 'America/Chicago', MEX: 'America/Mexico_City',
  DEN: 'America/Denver', SLC: 'America/Denver', PHX: 'America/Phoenix', ABQ: 'America/Denver',
  LAX: 'America/Los_Angeles', SFO: 'America/Los_Angeles', SJC: 'America/Los_Angeles', OAK: 'America/Los_Angeles', SAN: 'America/Los_Angeles', SEA: 'America/Los_Angeles', PDX: 'America/Los_Angeles', LAS: 'America/Los_Angeles', YVR: 'America/Vancouver', ANC: 'America/Anchorage', HNL: 'Pacific/Honolulu', OGG: 'Pacific/Honolulu',
  CUN: 'America/Cancun', SJU: 'America/Puerto_Rico', NAS: 'America/Nassau', PUJ: 'America/Santo_Domingo', SJO: 'America/Costa_Rica', PTY: 'America/Panama', BOG: 'America/Bogota', LIM: 'America/Lima', SCL: 'America/Santiago', EZE: 'America/Argentina/Buenos_Aires', GRU: 'America/Sao_Paulo', GIG: 'America/Sao_Paulo',
  // Europe
  LHR: 'Europe/London', LGW: 'Europe/London', STN: 'Europe/London', MAN: 'Europe/London', EDI: 'Europe/London', DUB: 'Europe/Dublin', SNN: 'Europe/Dublin', CDG: 'Europe/Paris', ORY: 'Europe/Paris', NCE: 'Europe/Paris', LYS: 'Europe/Paris', AMS: 'Europe/Amsterdam', BRU: 'Europe/Brussels', FRA: 'Europe/Berlin', MUC: 'Europe/Berlin', BER: 'Europe/Berlin', HAM: 'Europe/Berlin', DUS: 'Europe/Berlin', ZRH: 'Europe/Zurich', GVA: 'Europe/Zurich', VIE: 'Europe/Vienna', PRG: 'Europe/Prague', WAW: 'Europe/Warsaw', BUD: 'Europe/Budapest', CPH: 'Europe/Copenhagen', ARN: 'Europe/Stockholm', OSL: 'Europe/Oslo', HEL: 'Europe/Helsinki', KEF: 'Atlantic/Reykjavik',
  MAD: 'Europe/Madrid', BCN: 'Europe/Madrid', AGP: 'Europe/Madrid', PMI: 'Europe/Madrid', LIS: 'Europe/Lisbon', OPO: 'Europe/Lisbon', FCO: 'Europe/Rome', MXP: 'Europe/Rome', VCE: 'Europe/Rome', NAP: 'Europe/Rome', ATH: 'Europe/Athens', IST: 'Europe/Istanbul', SAW: 'Europe/Istanbul',
  // Middle East, Africa
  DXB: 'Asia/Dubai', AUH: 'Asia/Dubai', DOH: 'Asia/Qatar', TLV: 'Asia/Jerusalem', AMM: 'Asia/Amman', CAI: 'Africa/Cairo', JNB: 'Africa/Johannesburg', CPT: 'Africa/Johannesburg', NBO: 'Africa/Nairobi', ADD: 'Africa/Addis_Ababa', CMN: 'Africa/Casablanca', LOS: 'Africa/Lagos',
  // Asia, Pacific
  DEL: 'Asia/Kolkata', BOM: 'Asia/Kolkata', BLR: 'Asia/Kolkata', MAA: 'Asia/Kolkata', HYD: 'Asia/Kolkata', CCU: 'Asia/Kolkata', AMD: 'Asia/Kolkata', COK: 'Asia/Kolkata', GOI: 'Asia/Kolkata', CMB: 'Asia/Colombo', KTM: 'Asia/Kathmandu', DAC: 'Asia/Dhaka', KHI: 'Asia/Karachi', LHE: 'Asia/Karachi',
  BKK: 'Asia/Bangkok', SIN: 'Asia/Singapore', KUL: 'Asia/Kuala_Lumpur', CGK: 'Asia/Jakarta', DPS: 'Asia/Makassar', MNL: 'Asia/Manila', SGN: 'Asia/Ho_Chi_Minh', HAN: 'Asia/Bangkok', HKG: 'Asia/Hong_Kong', PEK: 'Asia/Shanghai', PKX: 'Asia/Shanghai', PVG: 'Asia/Shanghai', SHA: 'Asia/Shanghai', CAN: 'Asia/Shanghai', TPE: 'Asia/Taipei', ICN: 'Asia/Seoul', GMP: 'Asia/Seoul', NRT: 'Asia/Tokyo', HND: 'Asia/Tokyo', KIX: 'Asia/Tokyo',
  SYD: 'Australia/Sydney', MEL: 'Australia/Melbourne', BNE: 'Australia/Brisbane', PER: 'Australia/Perth', AKL: 'Pacific/Auckland',
};

const WORD = /\b([A-Z]{3})\b/g;

/** Finds an airport code in text such as "JFK", "New York (JFK)" or "JFK Terminal 4" and returns its timezone. */
export function tzForPlace(place: string | null | undefined): string | null {
  if (!place) return null;
  for (const m of place.toUpperCase().matchAll(WORD)) if (T[m[1]!]) return T[m[1]!]!;
  return null;
}
