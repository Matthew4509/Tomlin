// The table of the network door (src/jobrun/node.ts workerRoute): each door answered by its exact path, and the
// handler that answers it. workerRoute looks a door up here after its own checks; doors matched by how their path
// starts are still tried there, after this table.
import * as guestpass from '../../guestpass.ts';
import * as hostpin from '../../hostpin.ts';
import { POWER_DOOR } from '../../poweroff.ts';
import { MELODY_DOOR } from '../../melodyswitch.ts';
import { melodySet } from './melody.ts';
import { PERM_DOOR } from '../../permset.ts';
import { VIDEO_DOORS } from '../../videolink.ts';
import { LOOP_DOOR } from '../loopask.ts';
import type { Door } from './door.ts';
import { appFiles, video } from './files.ts';
import { hardwareRescan, hello, stats } from './hello.ts';
import { agents, logDoor, result, stop, taken, usage } from './outbox.ts';
import { ctxSet, downloads, driveJobs, failedRemove, free, letGo, load, modelRemove, modelsWhere, runSet, torrentFolder, modelToDrive } from './models.ts';
import { askAnswer, awayEnd, back, claim, claimState, hostPin, ownerSetDoor, permSet, powerOff } from './owner.ts';
import { clockSet } from './clock.ts';
import { CLOCK_DOOR } from '../../clocksync.ts';
import { passAnswer, passAsk, passesPut } from './passes.ts';
import { clusterSetDoor, peerCopyDoor, peerPingDoor, peerPut } from './peers.ts';
import { BACKUP_DOORS, backups } from './backups.ts';
import { loopAnswer, retired, toolResult, work } from './work.ts';
import { compute, computeStop } from './compute.ts';
import { COMPUTE_DOOR, COMPUTE_STOP_DOOR } from '../../compute.ts';
import { gpuCompute } from './gpu.ts';
import { GPU_DOOR } from '../../gpu.ts';
import { DRIVE_INSTALL_DOOR, DRIVE_LIST_DOOR, DRIVE_STATE_DOOR } from '../../driveinstall.ts';
import { NVFIX_CHECK_DOOR, NVFIX_START_DOOR } from '../../nvfix.ts';
import { nvfix } from './nvfix.ts';
import { ramTest } from './ramtest.ts';
import { RAM_TEST_DOOR } from '../../ramtest.ts';
import { driveList } from './drives.ts';
import { mcpCall, mcpList } from './mcp.ts';
import { MCP_CALL_DOOR, MCP_LIST_DOOR } from '../../mcp/linked.ts';
import { SAID_DOOR, streamSaid } from '../streamlog.ts';
import { appUse } from './appuse.ts';
import { APP_USE_DOOR } from '../../appuse.ts';

export const DOORS: Record<string, Door> = {
  '/worker/hello': hello,
  '/worker/stats': stats,
  // A linked PC's check of a model it streamed or copied with this PC: logged here too (src/jobrun/streamlog.ts).
  [SAID_DOOR]: streamSaid,
  '/worker/hardware-rescan': hardwareRescan,
  [guestpass.ASK_DOOR]: passAsk,
  '/worker/pass-answer': passAnswer,
  '/worker/passes-put': passesPut,
  '/worker/peer-put': peerPut,
  '/worker/cluster-set': clusterSetDoor,
  '/worker/peer-ping': peerPingDoor,
  '/worker/peer-copy': peerCopyDoor,
  '/worker/ask-answer': askAnswer,
  '/worker/back': back,
  '/worker/away-end': awayEnd,
  '/worker/owner-set': ownerSetDoor,
  '/worker/claim': claim,
  '/worker/claim-state': claimState,
  [POWER_DOOR]: powerOff,
  // Melody on startup, switched by a stick's admin PC (src/melodyswitch.ts): a host's door only.
  [MELODY_DOOR]: melodySet,
  [PERM_DOOR]: permSet,
  // The admin PC's time, to set this PC's clock to (src/clocksync.ts): a host's door only.
  [CLOCK_DOOR]: clockSet,
  // What a host's app says it uses here, for the lock screen and the log (src/appuse.ts): a host's door only.
  [APP_USE_DOOR]: appUse,
  // The MCP servers this PC offers its linked PCs (src/mcp/linked.ts): a host's doors only.
  [MCP_LIST_DOOR]: mcpList,
  [MCP_CALL_DOOR]: mcpCall,
  [hostpin.SET_DOOR]: hostPin,
  [hostpin.DROP_DOOR]: hostPin,
  '/worker/fetch-start': downloads,
  '/worker/fetch-state': downloads,
  '/worker/fetch-stop': downloads,
  '/worker/dl-queue': downloads,
  '/worker/dl-cancel': downloads,
  '/worker/dl-again': downloads,
  '/worker/dl-clear': downloads,
  '/worker/dl-remove': downloads,
  '/worker/drive-jobs': driveJobs,
  '/worker/models-where': modelsWhere,
  '/worker/torrent-folder': torrentFolder,
  '/worker/model-to-drive': modelToDrive,
  // Backup drives on this PC, for a linked admin PC (src/jobrun/doors/backups.ts).
  ...Object.fromEntries(BACKUP_DOORS.map(path => [path, backups])),
  '/worker/run-set': runSet,
  '/worker/model-remove': modelRemove,
  '/worker/failed-remove': failedRemove,
  '/worker/ctx-set': ctxSet,
  '/worker/free': free,
  '/worker/let-go': letGo,
  '/worker/load': load,
  ...Object.fromEntries(VIDEO_DOORS.map(path => [path, video])),
  '/worker/update-list': appFiles,
  '/worker/update-get': appFiles,
  '/worker/switch': retired,
  '/worker/run': work,
  '/worker/draw': work,
  '/worker/tool-result': toolResult,
  [LOOP_DOOR]: loopAnswer,
  '/worker/result': result,
  '/worker/taken': taken,
  '/worker/stop': stop,
  '/worker/usage': usage,
  '/worker/agents': agents,
  '/worker/log': logDoor,
  // An app's WebAssembly job, run on this PC's CPU and RAM (src/compute.ts).
  [COMPUTE_DOOR]: compute,
  [COMPUTE_STOP_DOOR]: computeStop,
  // An app's WebGPU compute shader, run on this PC's graphics card (src/gpu.ts); stopped at COMPUTE_STOP_DOOR.
  [GPU_DOOR]: gpuCompute,
  // A Bootable USB stick's drives, and installing TOMLIN onto one (src/driveinstall.ts): its admin PC only.
  [DRIVE_LIST_DOOR]: driveList,
  [DRIVE_INSTALL_DOOR]: driveList,
  [DRIVE_STATE_DOOR]: driveList,
  // A Linux node's graphics card check, and NVIDIA's driver put in by its root helper (src/nvfix.ts): the fix for its admin PC only.
  [NVFIX_CHECK_DOOR]: nvfix,
  [NVFIX_START_DOOR]: nvfix,
  // A Linux node's RAM test and the kernel's memory errors (src/ramtest.ts, src/ramwatch.ts): a host's door only.
  [RAM_TEST_DOOR]: ramTest,
};
