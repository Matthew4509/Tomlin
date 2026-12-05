// Doors of the network door that hand files to a linked PC in sealed pieces: a clip made here (src/videolink.ts), and
// this PC's own app files for a PC that pulls its TOMLIN.
import * as link from '../../link.ts';
import type { Door } from './door.ts';

// A clip for a linked PC (src/videolink.ts): its own refusals for the owner's use and lock, its own sealed answers.
export const video: Door = async (c, n) => {
  const { res, p, body, who, keys, sealId } = c;
  const { workerJson, keepOf, videoNode, followerOf } = n;
  return await videoNode.handle(p, body, { key: keepOf(who), name: who.name }, {
    json: (status, value) => workerJson(res, status, value),
    stream: () => followerOf(res),
    piece: bytes => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(link.sealBytes(link.toHost(keys), bytes, `piece|${sealId}`));
    },
  });
};

// This PC's own app files, read-only, for a linked PC that pulls its TOMLIN (only with its owner's tick).
export const appFiles: Door = async (c, n) => {
  const { res, p, body, keys, sealId } = c;
  const { workerJson } = n;
  const a = await n.giveNode(p, body);
  if ('piece' in a) {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(link.sealBytes(link.toHost(keys), a.piece, `piece|${sealId}`));
  }
  return workerJson(res, a.status, a.json);
};
