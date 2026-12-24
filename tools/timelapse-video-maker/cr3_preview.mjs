// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The JPEG inside a Canon CR3, the raw format of Canon's cameras from 2018 on (the EOS M50 first).
//
// A CR3 is an ISO media file, like an MP4: a list of boxes, each its size and a four-letter type,
// some holding more boxes. The movie box ("moov") holds the tracks ("trak"), and the first track is
// the camera's JPEG of the picture as shot: its sample entry is "CRAW", and its one sample, a whole
// baseline JPEG, lies where its chunk offset ("co64", or "stco") says, as long as its sample size
// ("stsz") says. That held in all 38 CR3s of eight bodies read on 2026-12-11 (M50, R, 90D, G7 X
// Mark III, R5, R6, R6 Mark II, R6 Mark III), RAW and C-RAW, crop and dual pixel: full size each
// time, 6000 x 4000 to 8192 x 5464. How the camera was held is in a TIFF block, "CMT1", in a box of
// Canon's own ("uuid") at the start of the movie box.
//
// A CR3 whose first track is not that JPEG (a raw burst roll, or a body laid out otherwise) gets no
// answer here, and the page sets it aside with its reason (`raw_preview.mjs`).

const BOX_HEADER_BYTES = 8
const LARGE_BOX_HEADER_BYTES = 16
const LARGE_BOX_SIZE = 1
const BOX_TO_THE_END = 0
const JPEG_SAMPLE_ENTRY = 'CRAW'
const UUID_BYTES = 16
const UPRIGHT = 1
// Where fields lie in these full boxes' bodies, past the version and flags (4 bytes) and, in a list,
// the entry count (4 more): the type of "stsd"'s first entry, after that entry's size.
const STSD_FIRST_ENTRY_TYPE_AT = 12
const STSZ_SAMPLE_SIZE_AT = 4
const STSZ_FIRST_ENTRY_AT = 12
const CHUNK_OFFSET_FIRST_ENTRY_AT = 8

/**
 * Where the JPEG of a CR3's first track lies, and how the camera was held; null when the first
 * track is not that JPEG.
 * @param {{ short: (offset: number) => number, long: (offset: number) => number }} bigEndian  the
 *   file's numbers, read big-endian, refusing an offset past the bytes read
 * @param {(start: number) => number} orientationOfTiffAt  the orientation of a TIFF block
 * @param {number} fileLength  how many bytes were read
 * @returns {{ jpegStart: number, jpegLength: number, orientation: number } | null}
 */
export function cr3PreviewInside(bigEndian, orientationOfTiffAt, fileLength) {
  const movie = boxIn(bigEndian, 0, fileLength, 'moov')
  const firstTrack = movie && boxIn(bigEndian, movie.body, movie.end, 'trak')
  const sampleTable = firstTrack && boxAt(bigEndian, firstTrack, ['mdia', 'minf', 'stbl'])
  if (!sampleTable) return null
  const sampleEntry = boxIn(bigEndian, sampleTable.body, sampleTable.end, 'stsd')
  if (!sampleEntry || typeAt(bigEndian, sampleEntry.body + STSD_FIRST_ENTRY_TYPE_AT) !== JPEG_SAMPLE_ENTRY) return null
  const jpegLength = firstSampleSize(bigEndian, sampleTable)
  const jpegStart = firstChunkOffset(bigEndian, sampleTable)
  if (!jpegLength || jpegStart === null) return null

  const tiffStart = canonTiffStart(bigEndian, movie)
  const orientation = tiffStart === null ? UPRIGHT : orientationOfTiffAt(tiffStart)

  return { jpegStart, jpegLength, orientation }
}

function firstSampleSize(bigEndian, sampleTable) {
  const sizes = boxIn(bigEndian, sampleTable.body, sampleTable.end, 'stsz')
  if (!sizes) return 0
  const everySampleSize = bigEndian.long(sizes.body + STSZ_SAMPLE_SIZE_AT)

  return everySampleSize || bigEndian.long(sizes.body + STSZ_FIRST_ENTRY_AT)
}

// A 64-bit offset is read as its low half: a file of over 4 GB is not a photograph.
function firstChunkOffset(bigEndian, sampleTable) {
  const large = boxIn(bigEndian, sampleTable.body, sampleTable.end, 'co64')
  if (large) return bigEndian.long(large.body + CHUNK_OFFSET_FIRST_ENTRY_AT + 4)
  const small = boxIn(bigEndian, sampleTable.body, sampleTable.end, 'stco')

  return small ? bigEndian.long(small.body + CHUNK_OFFSET_FIRST_ENTRY_AT) : null
}

// Where the "CMT1" box's TIFF block starts, in Canon's box at the head of the movie box.
function canonTiffStart(bigEndian, movie) {
  const canon = boxIn(bigEndian, movie.body, movie.end, 'uuid')
  const tiffBox = canon && boxIn(bigEndian, canon.body + UUID_BYTES, canon.end, 'CMT1')

  return tiffBox ? tiffBox.body : null
}

// A box inside boxes inside a box, by their types in order.
function boxAt(bigEndian, outer, types) {
  return types.reduce((found, type) => found && boxIn(bigEndian, found.body, found.end, type), outer)
}

// The first box of a type between two offsets: where its body starts and where it ends.
function boxIn(bigEndian, start, end, wantedType) {
  let offset = start
  while (offset + BOX_HEADER_BYTES <= end) {
    const box = boxHeaderAt(bigEndian, offset, end)
    if (box.type === wantedType) return box
    if (box.end <= offset) return null
    offset = box.end
  }

  return null
}

function boxHeaderAt(bigEndian, offset, end) {
  const size = bigEndian.long(offset)
  const type = typeAt(bigEndian, offset + 4)
  if (size === LARGE_BOX_SIZE) {
    const largeSize = bigEndian.long(offset + 12)

    return { type, body: offset + LARGE_BOX_HEADER_BYTES, end: offset + largeSize }
  }
  const boxEnd = size === BOX_TO_THE_END ? end : offset + size

  return { type, body: offset + BOX_HEADER_BYTES, end: boxEnd }
}

function typeAt(bigEndian, offset) {
  const code = bigEndian.long(offset)

  return String.fromCharCode(code >>> 24, (code >>> 16) & 0xff, (code >>> 8) & 0xff, code & 0xff)
}
