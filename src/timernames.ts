// Names TOMLIN's timers and requests as steps from the very start (src/loopwatch.ts nameTimers), so a stop of its one
// thread names the last step before it. Imported first by src/server.ts: the timers other modules set as they load are
// named too.
import { nameTimers } from './loopwatch.ts';

nameTimers();
