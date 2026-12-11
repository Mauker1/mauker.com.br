// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The JPEG a raw file carries inside it, Nikon's (NEF), Canon's (CR2) or Olympus's (ORF), so a card
// shot in raw makes a video too.
//
// Both are TIFF files: a chain of directories, each a list of tagged values, with more directories
// hung under the first (SubIFDs). Nikon's cameras keep a JPEG of the picture as shot in one of them,
// at or close to full size (4928 x 3264 in a D7000's 4992 x 3280 NEF), marked by where it starts
// (tag 0x201) and how long it is (tag 0x202). Canon's keep theirs in the first directory as that
// directory's own image: one strip (tags 0x111 and 0x117) compressed as JPEG (tag 0x103 is 6).
// A 1000D's is 1936 x 1288, half its 3888 x 2592; newer Canon bodies keep one at full size. A CR2's
// 0x201 JPEG is a 160 x 120 thumbnail, and its last directory holds the raw data as a lossless JPEG
// no browser opens, so only the first directory's strip is taken (read from a 1000D's CR2,
// 2026-12-11). This reads the directories, takes the largest JPEG of these, and hands it on as an
// ordinary JPEG file. It is the camera's own rendering of the picture, not a development of the raw
// data: that would need a raw converter this page does not carry.
//
// An Olympus ORF starts "IIRO" rather than TIFF's own mark, and its first directory holds only the
// raw data. Its JPEG is in the maker note, Olympus's own block inside the Exif directory, whose
// directory's camera settings (tag 0x2020) give the JPEG's start and length (tags 0x101 and
// 0x102). The block has been laid out three ways (`OLYMPUS_MAKER_NOTES`, read from 15 ORF and ORI
// files of nine bodies, 2026-12-11): "OLYMP" on the oldest (an E-500), offsets counted from the
// file's start; "OLYMPUS" and its own byte order from about 2007 (E-3, E-420, the OM-D bodies),
// offsets from the block's start; "OM SYSTEM" on OM Digital Solutions' bodies (OM-1, OM-5). The
// older bodies keep a JPEG of 1600 x 1200 there, the newer ones 3200 x 2400. In an ORF only that
// JPEG is taken: the 160 x 120 thumbnail TIFF tags point to is never a picture for a video. A
// maker note laid out in a fourth way is not guessed at: `isLaidOutAsKnown` says so, and the page
// sets that file aside with its reason rather than show some other picture.
//
// A Canon CR3 is not a TIFF file at all but an ISO media file, like an MP4: `cr3_preview.mjs`.
//
// The embedded JPEG has no orientation tag of its own; the camera writes it once, in the raw file's
// first directory. When the camera was turned, a small Exif block carrying that tag is written into
// the JPEG, so the browser turns the picture the same way it turns a camera's JPEG.

import { cr3PreviewInside } from './cr3_preview.mjs'

const TAG_COMPRESSION = 0x0103
const TAG_STRIP_START = 0x0111
const TAG_STRIP_LENGTH = 0x0117
const COMPRESSED_AS_JPEG = 6
const TAG_ORIENTATION = 0x0112
const TAG_SUB_DIRECTORIES = 0x014a
const TAG_JPEG_START = 0x0201
const TAG_JPEG_LENGTH = 0x0202
const TIFF_TYPE_SHORT = 3
const DIRECTORY_ENTRY_BYTES = 12
const UPRIGHT = 1
// How many strips a directory's image is in, kept beside its tags under a key no tag can have: one
// strip's start is held in the entry, more are a list the entry points to, which is not read.
const STRIP_COUNT = 'strips'
const TAG_EXIF = 0x8769
const TAG_MAKER_NOTE = 0x927c
const TAG_OLYMPUS_CAMERA_SETTINGS = 0x2020
const TAG_OLYMPUS_PREVIEW_START = 0x0101
const TAG_OLYMPUS_PREVIEW_LENGTH = 0x0102
// The Olympus maker notes the page reads: the mark the block starts with, where in it its byte
// order is written (none: the file's own), where its directory starts, and whether its offsets
// count from the block's start or the file's. The longer marks first, as "OLYMP" begins "OLYMPUS".
const OLYMPUS_MAKER_NOTES = [
  { mark: 'OM SYSTEM\0\0\0', byteOrderAt: 12, directoryAt: 16, offsetsFromNote: true },
  { mark: 'OLYMPUS\0', byteOrderAt: 8, directoryAt: 12, offsetsFromNote: true },
  { mark: 'OLYMP\0', byteOrderAt: null, directoryAt: 8, offsetsFromNote: false },
]
const LONGEST_OLYMPUS_MARK = 16
// What follows a TIFF file's byte order: 42 in a TIFF, "RO" or "RS" in an Olympus ORF.
const OLYMPUS_MARKS_AFTER_BYTE_ORDER = new Set(['RO', 'OR', 'RS', 'SR'])

// The directories sit at the start of the file (within the first 170 KB on a D7000), so only the
// start is read to find the JPEG, not the whole 20 MB file. A file laid out otherwise is read whole.
const START_OF_FILE_BYTES = 1024 * 1024

export class RawPreviewMissing extends Error {}

export class OutsideTheBytesRead extends Error {}

/**
 * Where the largest JPEG inside a raw file lies, and how the camera was held.
 * @param {Uint8Array} rawBytes  the file, or its start
 * @returns {{ jpegStart: number, jpegLength: number, orientation: number }}
 */
export function previewInsideRaw(rawBytes) {
  if (isIsoMediaFile(rawBytes)) return cr3Preview(rawBytes)
  const tiff = tiffReader(rawBytes)
  const firstDirectory = tiff.long(4)
  const directories = directoriesFrom(tiff, firstDirectory)
  const previews = isOlympusRaw(rawBytes)
    ? olympusMakerNoteJpeg(rawBytes, tiff, directories[0])
    : tiffTaggedJpegs(directories).concat(firstDirectoryJpeg(directories[0]))
  if (previews.length === 0) throw new RawPreviewMissing('it has no JPEG inside it that this page can read.')
  const largest = previews.reduce((kept, preview) => (preview.jpegLength > kept.jpegLength ? preview : kept))
  const orientation = directories[0].get(TAG_ORIENTATION) ?? UPRIGHT

  return { ...largest, orientation }
}

// The JPEGs marked by 0x201 and 0x202 in any directory: a NEF's and an ARW's, and a CR2's thumbnail.
function tiffTaggedJpegs(directories) {
  return directories
    .filter((directory) => directory.has(TAG_JPEG_START) && directory.has(TAG_JPEG_LENGTH))
    .map((directory) => ({ jpegStart: directory.get(TAG_JPEG_START), jpegLength: directory.get(TAG_JPEG_LENGTH) }))
}

function isOlympusRaw(rawBytes) {
  return OLYMPUS_MARKS_AFTER_BYTE_ORDER.has(String.fromCharCode(rawBytes[2], rawBytes[3]))
}

// An ISO media file says what it is in its first box, "ftyp", 4 bytes in.
function isIsoMediaFile(rawBytes) {
  return String.fromCharCode(...rawBytes.subarray(4, 8)) === 'ftyp'
}

function cr3Preview(rawBytes) {
  const orientationAt = (start) => orientationOfTiffAt(rawBytes, start)
  const preview = cr3PreviewInside(readerInOrder(rawBytes, 'MM'), orientationAt, rawBytes.length)
  if (preview === null) throw new RawPreviewMissing('its first track is not the JPEG a Canon CR3 keeps there.')

  return preview
}

// The orientation in a TIFF block inside another file, its offsets counted from the block's start.
function orientationOfTiffAt(rawBytes, start) {
  const tiff = tiffReader(rawBytes.subarray(start))

  return directoryAt(tiff, tiff.long(4)).values.get(TAG_ORIENTATION) ?? UPRIGHT
}

// The first directory's own image, when it is one strip of JPEG: a CR2's preview. None otherwise.
function firstDirectoryJpeg(firstDirectory) {
  const isOneJpegStrip = firstDirectory.get(TAG_COMPRESSION) === COMPRESSED_AS_JPEG
    && firstDirectory.has(TAG_STRIP_START) && firstDirectory.has(TAG_STRIP_LENGTH)
    && firstDirectory.get(STRIP_COUNT) === 1
  if (!isOneJpegStrip) return []

  return [{ jpegStart: firstDirectory.get(TAG_STRIP_START), jpegLength: firstDirectory.get(TAG_STRIP_LENGTH) }]
}

// The JPEG Olympus's maker note points to, in one of the layouts the page knows. None otherwise.
function olympusMakerNoteJpeg(rawBytes, tiff, firstDirectory) {
  if (!firstDirectory.has(TAG_EXIF)) return []
  const exif = directoryAt(tiff, firstDirectory.get(TAG_EXIF)).values
  if (!exif.has(TAG_MAKER_NOTE)) return []
  const noteStart = exif.get(TAG_MAKER_NOTE)
  const noteHead = String.fromCharCode(...rawBytes.subarray(noteStart, noteStart + LONGEST_OLYMPUS_MARK))
  const layout = OLYMPUS_MAKER_NOTES.find((known) => noteHead.startsWith(known.mark))
  if (layout === undefined) return []
  const note = layout.byteOrderAt === null ? tiff : readerInOrder(rawBytes, noteHead.slice(layout.byteOrderAt, layout.byteOrderAt + 2))
  const offsetsFrom = layout.offsetsFromNote ? noteStart : 0
  const noteDirectory = directoryAt(note, noteStart + layout.directoryAt).values
  if (!noteDirectory.has(TAG_OLYMPUS_CAMERA_SETTINGS)) return []
  const settings = directoryAt(note, offsetsFrom + noteDirectory.get(TAG_OLYMPUS_CAMERA_SETTINGS)).values
  if (!settings.has(TAG_OLYMPUS_PREVIEW_START) || !settings.has(TAG_OLYMPUS_PREVIEW_LENGTH)) return []

  return [{ jpegStart: offsetsFrom + settings.get(TAG_OLYMPUS_PREVIEW_START), jpegLength: settings.get(TAG_OLYMPUS_PREVIEW_LENGTH) }]
}

/**
 * Whether the page knows where this raw file keeps its JPEG, from the start of the file alone. A
 * raw file laid out in a way it does not know is set aside, named, before anything is made.
 * @param {Blob} rawFile
 * @returns {Promise<boolean>}
 */
export async function isLaidOutAsKnown(rawFile, startOfFileBytes = START_OF_FILE_BYTES) {
  try {
    await previewOfFile(rawFile, startOfFileBytes)

    return true
  } catch (failure) {
    if (failure instanceof RawPreviewMissing || failure instanceof OutsideTheBytesRead) return false
    throw failure
  }
}

/**
 * The JPEG inside a raw file, as a file the browser can open, turned as the camera was.
 * @param {Blob} rawFile
 * @returns {Promise<Blob>}
 */
export async function jpegInsideRaw(rawFile, startOfFileBytes = START_OF_FILE_BYTES) {
  const preview = await previewOfFile(rawFile, startOfFileBytes)
  const jpegEnd = preview.jpegStart + preview.jpegLength
  if (jpegEnd > rawFile.size) throw new RawPreviewMissing('the JPEG inside it runs past the end of the file.')
  const jpegBytes = new Uint8Array(await rawFile.slice(preview.jpegStart, jpegEnd).arrayBuffer())
  if (jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) throw new RawPreviewMissing('what it marks as a JPEG is not one.')

  return new Blob([jpegTurnedAsShot(jpegBytes, preview.orientation)], { type: 'image/jpeg' })
}

/** The JPEG with an Exif block carrying the camera's orientation, or unchanged when upright. */
export function jpegTurnedAsShot(jpegBytes, orientation) {
  if (orientation === UPRIGHT) return jpegBytes
  const exif = orientationExifSegment(orientation)
  const turned = new Uint8Array(jpegBytes.length + exif.length)
  turned.set(jpegBytes.subarray(0, 2))
  turned.set(exif, 2)
  turned.set(jpegBytes.subarray(2), 2 + exif.length)

  return turned
}

async function previewOfFile(rawFile, startOfFileBytes) {
  const startOfFile = new Uint8Array(await rawFile.slice(0, startOfFileBytes).arrayBuffer())
  try {
    return previewInsideRaw(startOfFile)
  } catch (failure) {
    if (!(failure instanceof OutsideTheBytesRead) || startOfFile.length === rawFile.size) throw failure
  }

  return previewInsideRaw(new Uint8Array(await rawFile.arrayBuffer()))
}

// Every directory, the first one first: the main chain and the SubIFDs hung under any of them. A
// directory already seen is not read again, so a damaged file that points back cannot loop.
function directoriesFrom(tiff, firstDirectory) {
  const waiting = [firstDirectory]
  const seen = new Set()
  const directories = []
  while (waiting.length > 0) {
    const offset = waiting.shift()
    if (offset === 0 || seen.has(offset)) continue
    seen.add(offset)
    const directory = directoryAt(tiff, offset)
    directories.push(directory.values)
    waiting.push(...directory.subDirectories, directory.next)
  }

  return directories
}

function directoryAt(tiff, offset) {
  const entryCount = tiff.short(offset)
  const entryOffsets = Array.from({ length: entryCount }, (_, entryNumber) => offset + 2 + entryNumber * DIRECTORY_ENTRY_BYTES)
  const values = new Map(entryOffsets.map((entry) => [tiff.short(entry), firstValueOf(tiff, entry)]))
  const stripEntry = entryOffsets.find((entry) => tiff.short(entry) === TAG_STRIP_START)
  if (stripEntry !== undefined) values.set(STRIP_COUNT, tiff.long(stripEntry + 4))
  const subDirectoryEntry = entryOffsets.find((entry) => tiff.short(entry) === TAG_SUB_DIRECTORIES)
  const subDirectories = subDirectoryEntry === undefined ? [] : subDirectoryOffsets(tiff, subDirectoryEntry)
  const next = tiff.long(offset + 2 + entryCount * DIRECTORY_ENTRY_BYTES)

  return { values, subDirectories, next }
}

// A tag's value when it is one number held in the entry itself, which is all this file reads.
function firstValueOf(tiff, entry) {
  const isShort = tiff.short(entry + 2) === TIFF_TYPE_SHORT

  return isShort ? tiff.short(entry + 8) : tiff.long(entry + 8)
}

// One SubIFD is held in the entry; more are a list of offsets the entry points to.
function subDirectoryOffsets(tiff, entry) {
  const count = tiff.long(entry + 4)
  if (count === 1) return [tiff.long(entry + 8)]
  const listStart = tiff.long(entry + 8)

  return Array.from({ length: count }, (_, listNumber) => tiff.long(listStart + listNumber * 4))
}

function tiffReader(rawBytes) {
  return readerInOrder(rawBytes, String.fromCharCode(rawBytes[0], rawBytes[1]))
}

// A reader of the file's numbers in the byte order named: "II" little-endian, "MM" big-endian. An
// Olympus maker note names its own, which need not be the file's.
function readerInOrder(rawBytes, byteOrder) {
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
  if (byteOrder !== 'II' && byteOrder !== 'MM') throw new RawPreviewMissing('it is not a TIFF-based raw file.')
  const littleEndian = byteOrder === 'II'
  const within = (offset, width) => {
    if (offset + width > rawBytes.length) throw new OutsideTheBytesRead()

    return offset
  }

  return {
    short: (offset) => view.getUint16(within(offset, 2), littleEndian),
    long: (offset) => view.getUint32(within(offset, 4), littleEndian),
  }
}

// APP1 "Exif": a big-endian TIFF header and one directory with the orientation, nothing else.
function orientationExifSegment(orientation) {
  return new Uint8Array([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ])
}
