// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pictures handed over by a printer's page (since 1.1.0). The plugin's page opens this tool in a
// new tab with OPENED_BY_PRINTER in its address and sends one folder of webcam pictures across,
// tab to tab: nothing is uploaded and this page still opens no connection of its own.
//
// The talk, in order: this tab says it is ready, then the printer sends a start (the folder and
// how many pictures), each picture (its file name and its bytes), and an end. The page only
// listens to the tab that opened it (page.mjs checks that); this module checks the rest: the order,
// one sender throughout, a name and a size that make sense, and that each picture is a JPEG. What
// does not pass ends the handoff with its reason, said on the page, and nothing is made from it.
//
// The kinds are spelled the same in the plugin's page (page_video_handoff_view.py); a test on that
// side holds the two together.

export const OPENED_BY_PRINTER = '#from-printer'

export const HANDOFF_KINDS = Object.freeze({
  ready: 'layer-intervalometer/video-tool-ready',
  start: 'layer-intervalometer/pictures-start',
  picture: 'layer-intervalometer/picture',
  end: 'layer-intervalometer/pictures-end',
})

const KIND_PREFIX = 'layer-intervalometer/'
const MOST_PICTURES = 20000
const LARGEST_PICTURE_BYTES = 50 * 1024 * 1024
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const PICTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.jpe?g$/i
const JPEG_START = [0xff, 0xd8, 0xff]

export class HandoffRefused extends Error {}

export function isJpeg(bytes) {
  const head = new Uint8Array(bytes, 0, Math.min(JPEG_START.length, bytes.byteLength))

  return head.length === JPEG_START.length && JPEG_START.every((value, place) => head[place] === value)
}

// Takes the printer's messages one by one. Each answers what happened: `null` for a message that is
// not part of the talk, else { step: 'started' | 'received' | 'complete', ... }. A message out of
// place throws HandoffRefused, and every message after it is refused too.
export function handoffReceiver() {
  const handoff = { sender: null, folder: null, expected: 0, files: [], refused: null }
  const steps = {
    [HANDOFF_KINDS.start]: (message, sender) => started(handoff, message, sender),
    [HANDOFF_KINDS.picture]: (message, sender) => received(handoff, message, sender),
    [HANDOFF_KINDS.end]: (message, sender) => completed(handoff, message, sender),
  }

  return {
    take(message, sender) {
      const step = steps[kindOf(message)]
      if (!step) return null
      if (handoff.refused) throw handoff.refused
      try {
        return step(message, sender)
      } catch (refusal) {
        handoff.refused = refusal

        throw refusal
      }
    },
  }
}

function kindOf(message) {
  const kind = typeof message === 'object' && message !== null ? message.kind : null

  return typeof kind === 'string' && kind.startsWith(KIND_PREFIX) ? kind : null
}

function started(handoff, message, sender) {
  if (handoff.sender !== null) refuse('the printer started sending a second time')
  if (!FOLDER_NAME.test(String(message.folder))) refuse('the printer named the folder in a way this page does not take')
  if (!Number.isInteger(message.count) || message.count < 1 || message.count > MOST_PICTURES) {
    refuse(`the printer announced ${message.count} pictures, and this page takes 1 to ${MOST_PICTURES}`)
  }
  handoff.sender = sender
  handoff.folder = message.folder
  handoff.expected = message.count

  return { step: 'started', folder: handoff.folder, expected: handoff.expected }
}

function received(handoff, message, sender) {
  fromTheSameSender(handoff, sender)
  if (handoff.files.length >= handoff.expected) refuse('the printer sent more pictures than it announced')
  handoff.files.push(pictureFile(message))

  return { step: 'received', folder: handoff.folder, count: handoff.files.length, expected: handoff.expected }
}

function completed(handoff, message, sender) {
  fromTheSameSender(handoff, sender)
  if (handoff.files.length !== handoff.expected) {
    refuse(`the printer sent ${handoff.files.length} of the ${handoff.expected} pictures it announced`)
  }

  return { step: 'complete', folder: handoff.folder, files: handoff.files }
}

function fromTheSameSender(handoff, sender) {
  if (handoff.sender === null) refuse('a picture came before the printer said what it would send')
  if (sender !== handoff.sender) refuse('a picture came from another page than the one sending')
}

function pictureFile(message) {
  const name = String(message.name)
  if (!PICTURE_NAME.test(name)) refuse('a picture was named in a way this page does not take (JPEG pictures only)')
  if (!(message.bytes instanceof ArrayBuffer)) refuse(`picture ${name} came without its bytes`)
  if (message.bytes.byteLength > LARGEST_PICTURE_BYTES) refuse(`picture ${name} is larger than a picture should be`)
  if (!isJpeg(message.bytes)) refuse(`picture ${name} is not a JPEG`)

  return new File([message.bytes], name, { type: 'image/jpeg' })
}

function refuse(reason) {
  throw new HandoffRefused(`The pictures from the printer were not taken: ${reason}.`)
}
