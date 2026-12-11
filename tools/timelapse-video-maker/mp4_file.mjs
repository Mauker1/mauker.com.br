// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An MP4 file around H.264 samples that are already encoded, with nothing third-party.
//
// The browser's VideoEncoder hands back encoded samples and the decoder configuration (the avcC
// record), but no file. This writes the smallest file every player takes: one video track, every
// sample in one chunk, and the index (moov) ahead of the samples (mdat), so a player or a web page
// can start playing before the whole file has arrived ("fast start").
//
// Samples are stored in the order given and played in that order: a file whose samples would have
// to be reordered for display (B-frames) is out of scope, and the page refuses an encoder that
// produces them rather than writing a file that plays wrong.
//
// The file comes back as a list of parts, so the samples, which are most of it, are never copied
// into one large buffer: a Blob is built straight from the list.

const MOVIE_TRACK_ID = 1
const FIXED_POINT_ONE = 0x00010000
const VOLUME_FULL = 0x0100
const LANGUAGE_UNDETERMINED = 0x55c4 // "und", packed as three 5-bit letters
const SCREEN_DOTS_PER_INCH = 0x00480000 // 72, as 16.16 fixed point
const COLOUR_DEPTH_24_BIT = 0x0018
const BOX_HEADER_BYTES = 8
const LARGE_BOX_HEADER_BYTES = 16
const LARGEST_PLAIN_BOX = 0xffffffff
const TRACK_ENABLED_IN_MOVIE = 0x000003
const DATA_IN_THIS_FILE = 0x000001
const VIDEO_MEDIA_HEADER_FLAGS = 0x000001

// The transformation matrix every unrotated track carries (ISO/IEC 14496-12, 8.2.2).
const IDENTITY_MATRIX = [FIXED_POINT_ONE, 0, 0, 0, FIXED_POINT_ONE, 0, 0, 0, 0x40000000]

/**
 * @typedef {object} EncodedSample
 * @property {Uint8Array} bytes      one access unit, length-prefixed NAL units (avc format)
 * @property {number} duration       in ticks of the movie's timescale
 * @property {boolean} isKeyframe    a sample a player can start decoding from
 */

/**
 * @param {object} movie
 * @param {number} movie.width
 * @param {number} movie.height
 * @param {number} movie.timescale             ticks per second
 * @param {Uint8Array} movie.avcConfiguration  the avcC record (VideoEncoder's decoderConfig.description)
 * @param {EncodedSample[]} movie.samples
 * @returns {Uint8Array[]} the file, in order
 */
export function mp4FileParts(movie) {
  refuseUnwritableMovie(movie)
  const fileType = fileTypeBox()
  const sampleBytes = movie.samples.reduce((total, sample) => total + sample.bytes.length, 0)
  const mediaHeader = mediaDataHeader(sampleBytes)
  // The index's own size does not depend on where the samples start (the offset is a fixed-width
  // field), so it is measured once with a stand-in offset and then written with the real one.
  const indexSize = movieBox(movie, 0).length
  const firstSampleOffset = fileType.length + indexSize + mediaHeader.length
  const index = movieBox(movie, firstSampleOffset)

  return [fileType, index, mediaHeader, ...movie.samples.map((sample) => sample.bytes)]
}

function refuseUnwritableMovie(movie) {
  if (movie.samples.length === 0) throw new Error('A video needs at least one picture.')
  if (!movie.samples[0].isKeyframe) throw new Error('The first sample must be a keyframe.')
  if (!(movie.avcConfiguration instanceof Uint8Array) || movie.avcConfiguration.length === 0) {
    throw new Error('The encoder gave no decoder configuration (avcC).')
  }
  if (!Number.isInteger(movie.timescale) || movie.timescale <= 0) {
    throw new Error(`The timescale must be a positive whole number, not ${movie.timescale}.`)
  }
}

function fileTypeBox() {
  return box('ftyp', fourCharacters('isom'), uint32(0x200), ...['isom', 'iso2', 'avc1', 'mp41'].map(fourCharacters))
}

function mediaDataHeader(sampleBytes) {
  const plainSize = BOX_HEADER_BYTES + sampleBytes
  if (plainSize <= LARGEST_PLAIN_BOX) return concatenate([uint32(plainSize), fourCharacters('mdat')])

  return concatenate([uint32(1), fourCharacters('mdat'), uint64(LARGE_BOX_HEADER_BYTES + sampleBytes)])
}

function movieBox(movie, firstSampleOffset) {
  const duration = movie.samples.reduce((total, sample) => total + sample.duration, 0)

  return box('moov', movieHeaderBox(movie.timescale, duration), trackBox(movie, duration, firstSampleOffset))
}

function movieHeaderBox(timescale, duration) {
  return fullBox('mvhd', 0, 0,
    uint32(0), uint32(0), uint32(timescale), uint32(duration),
    uint32(FIXED_POINT_ONE), uint16(VOLUME_FULL), zeros(10),
    ...IDENTITY_MATRIX.map(uint32), zeros(24),
    uint32(MOVIE_TRACK_ID + 1))
}

function trackBox(movie, duration, firstSampleOffset) {
  return box('trak', trackHeaderBox(movie, duration), mediaBox(movie, duration, firstSampleOffset))
}

function trackHeaderBox(movie, duration) {
  return fullBox('tkhd', 0, TRACK_ENABLED_IN_MOVIE,
    uint32(0), uint32(0), uint32(MOVIE_TRACK_ID), uint32(0), uint32(duration),
    zeros(8), uint16(0), uint16(0), uint16(0), uint16(0),
    ...IDENTITY_MATRIX.map(uint32),
    uint32(movie.width * FIXED_POINT_ONE), uint32(movie.height * FIXED_POINT_ONE))
}

function mediaBox(movie, duration, firstSampleOffset) {
  return box('mdia',
    fullBox('mdhd', 0, 0, uint32(0), uint32(0), uint32(movie.timescale), uint32(duration),
      uint16(LANGUAGE_UNDETERMINED), uint16(0)),
    fullBox('hdlr', 0, 0, uint32(0), fourCharacters('vide'), zeros(12), nullTerminated('VideoHandler')),
    mediaInformationBox(movie, firstSampleOffset))
}

function mediaInformationBox(movie, firstSampleOffset) {
  return box('minf',
    fullBox('vmhd', 0, VIDEO_MEDIA_HEADER_FLAGS, zeros(8)),
    box('dinf', fullBox('dref', 0, 0, uint32(1), fullBox('url ', 0, DATA_IN_THIS_FILE))),
    sampleTableBox(movie, firstSampleOffset))
}

function sampleTableBox(movie, firstSampleOffset) {
  return box('stbl',
    fullBox('stsd', 0, 0, uint32(1), avcSampleEntry(movie)),
    timeToSampleBox(movie.samples),
    syncSampleBox(movie.samples),
    // Every sample in one chunk: one row saying chunk 1 holds them all, and one chunk offset.
    fullBox('stsc', 0, 0, uint32(1), uint32(1), uint32(movie.samples.length), uint32(1)),
    fullBox('stsz', 0, 0, uint32(0), uint32(movie.samples.length),
      ...movie.samples.map((sample) => uint32(sample.bytes.length))),
    fullBox('stco', 0, 0, uint32(1), uint32(firstSampleOffset)))
}

function avcSampleEntry(movie) {
  return box('avc1',
    zeros(6), uint16(1),
    zeros(16), uint16(movie.width), uint16(movie.height),
    uint32(SCREEN_DOTS_PER_INCH), uint32(SCREEN_DOTS_PER_INCH), uint32(0), uint16(1),
    zeros(32), uint16(COLOUR_DEPTH_24_BIT), uint16(0xffff),
    box('avcC', movie.avcConfiguration))
}

// Durations run-length coded: a long run of equal frames is one row.
function timeToSampleBox(samples) {
  const runs = durationRuns(samples)

  return fullBox('stts', 0, 0, uint32(runs.length),
    ...runs.flatMap((run) => [uint32(run.sampleCount), uint32(run.duration)]))
}

export function durationRuns(samples) {
  return samples.reduce((runs, sample) => {
    const lastRun = runs.at(-1)
    if (lastRun && lastRun.duration === sample.duration) {
      lastRun.sampleCount += 1

      return runs
    }
    runs.push({ sampleCount: 1, duration: sample.duration })

    return runs
  }, [])
}

// Sample numbers count from one.
function syncSampleBox(samples) {
  const keyframeNumbers = samples.flatMap((sample, position) => (sample.isKeyframe ? [position + 1] : []))

  return fullBox('stss', 0, 0, uint32(keyframeNumbers.length), ...keyframeNumbers.map(uint32))
}

function box(type, ...contents) {
  const body = concatenate(contents)

  return concatenate([uint32(BOX_HEADER_BYTES + body.length), fourCharacters(type), body])
}

function fullBox(type, version, flags, ...contents) {
  return box(type, uint32((version << 24) | flags), ...contents)
}

function uint16(value) {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value)

  return bytes
}

function uint32(value) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value)

  return bytes
}

function uint64(value) {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value))

  return bytes
}

function zeros(byteCount) {
  return new Uint8Array(byteCount)
}

function fourCharacters(text) {
  return new TextEncoder().encode(text)
}

function nullTerminated(text) {
  return concatenate([new TextEncoder().encode(text), zeros(1)])
}

function concatenate(parts) {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  parts.reduce((offset, part) => {
    joined.set(part, offset)

    return offset + part.length
  }, 0)

  return joined
}
