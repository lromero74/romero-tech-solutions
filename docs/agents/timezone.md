# DST and timezones

## DST / Timezone Rule (post-2026-04-24)

Service-hour rate tiers are stored as **Pacific wall-clock**: `day_of_week`, `time_start`, `time_end` mean Pacific local literally, not UTC. UTC math happens once, at lookup, via `timezoneService.getBusinessDayAndTime(utcInstant)`.

**Anti-patterns** (will resurface the DST drift bug):
- `new Date(date).getDay()` — uses server-local TZ
- `pacificDate.setHours(h, 0, 0, 0).getUTCHours()` — uses browser-local TZ
- Comparing tier `time_start` against a string built from arbitrary Date methods

**The right pattern**:
```javascript
import { timezoneService } from '../utils/timezoneUtils.js';
const { dayOfWeek, timeString } = timezoneService.getBusinessDayAndTime(serviceRequestUtcInstant);
// then query tiers WHERE day_of_week = $1 AND time_start <= $2 AND time_end > $2
```

## Testing DST-sensitive code

For DST-sensitive code, write tests using fixed UTC instants spanning DST boundaries:
```javascript
new Date('2026-02-08T08:30:00Z')  // 12:30 AM Sunday PST (winter)
new Date('2026-07-12T07:30:00Z')  // 12:30 AM Sunday PDT (summer)
// Both should yield {dayOfWeek: 0, timeString: '00:30:00'}
```
