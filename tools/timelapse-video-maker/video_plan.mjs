// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the video will be, worked out before a single picture is encoded: its size, how many frames
// and how long, and what to ask the browser's H.264 encoder for.

// The sizes offered, by the width of the video. A picture narrower than the choice is never
// enlarged: the video keeps the pictures' own width instead.
export const VIDEO_WIDTHS = { '1080p': 1920, '4K': 3840 }

// About 0.15 bits per pixel per frame: a timelapse changes little between frames, and at this
// rate a 1080p one shows no blocking in the print's fine lines. 4K at 30 frames a second comes to
// about 44 Mbit/s, under what any H.264 level that fits 4K allows.
const BITS_PER_PIXEL_PER_FRAME = 0.15
const MICROSECONDS_PER_SECOND = 1_000_000
const TICKS_PER_FRAME = 1000

// H.264 levels (ITU-T H.264, table A-1): the most macroblocks a frame may have, the most a second,
// and the highest bitrate for the High profile (the Main profile's limit times 1.25), in kbit/s.
const H264_LEVELS = [
  { level: 31, frameMacroblocks: 3600, macroblocksPerSecond: 108000, highProfileKbps: 17500 },
  { level: 32, frameMacroblocks: 5120, macroblocksPerSecond: 216000, highProfileKbps: 25000 },
  { level: 40, frameMacroblocks: 8192, macroblocksPerSecond: 245760, highProfileKbps: 25000 },
  { level: 41, frameMacroblocks: 8192, macroblocksPerSecond: 245760, highProfileKbps: 62500 },
  { level: 42, frameMacroblocks: 8704, macroblocksPerSecond: 522240, highProfileKbps: 62500 },
  { level: 50, frameMacroblocks: 22080, macroblocksPerSecond: 589824, highProfileKbps: 168750 },
  { level: 51, frameMacroblocks: 36864, macroblocksPerSecond: 983040, highProfileKbps: 300000 },
  { level: 52, frameMacroblocks: 36864, macroblocksPerSecond: 2073600, highProfileKbps: 300000 },
  { level: 60, frameMacroblocks: 139264, macroblocksPerSecond: 4177920, highProfileKbps: 300000 },
  { level: 61, frameMacroblocks: 139264, macroblocksPerSecond: 8355840, highProfileKbps: 300000 },
  { level: 62, frameMacroblocks: 139264, macroblocksPerSecond: 16711680, highProfileKbps: 800000 },
]
const HIGH_PROFILE = '6400'
const MACROBLOCK_PIXELS = 16
const LEVEL_51_FRAME_MACROBLOCKS = H264_LEVELS.find((candidate) => candidate.level === 51).frameMacroblocks

/**
 * @param {object} choice
 * @param {number} choice.pictureCount
 * @param {number} choice.pictureWidth    of the first picture, as the browser opens it
 * @param {number} choice.pictureHeight
 * @param {keyof VIDEO_WIDTHS} choice.size
 * @param {number} choice.framesPerSecond
 * @param {number} choice.endHoldSeconds  how long the last picture stays on screen at the end
 */
export function videoPlan(choice) {
  const { width, height } = videoSize(choice.pictureWidth, choice.pictureHeight, VIDEO_WIDTHS[choice.size])
  const holdFrames = Math.round(choice.endHoldSeconds * choice.framesPerSecond)
  const frameCount = choice.pictureCount + holdFrames
  const bitrate = Math.round(width * height * choice.framesPerSecond * BITS_PER_PIXEL_PER_FRAME)

  return {
    width,
    height,
    framesPerSecond: choice.framesPerSecond,
    holdFrames,
    frameCount,
    seconds: frameCount / choice.framesPerSecond,
    picturesSeconds: choice.pictureCount / choice.framesPerSecond,
    bitrate,
    codec: h264Codec(width, height, choice.framesPerSecond, bitrate),
    timescale: choice.framesPerSecond * TICKS_PER_FRAME,
    ticksPerFrame: TICKS_PER_FRAME,
    microsecondsPerFrame: MICROSECONDS_PER_SECOND / choice.framesPerSecond,
    // A keyframe every second, so the video can be scrubbed through.
    keyframeEvery: choice.framesPerSecond,
  }
}

/**
 * The pictures' shape at the chosen width, both sides even as H.264's 4:2:0 colour needs, and no
 * larger a frame than levels 5.1 and 5.2 hold. Chrome's encoder goes no higher (it refused 6.0 on
 * Linux, 2026-12-05), and a camera's 3:2 picture at 3840 wide (3840 x 2560) is past that frame
 * size, so "4K" of a 3:2 picture comes out as 3744 x 2496 rather than not at all.
 */
export function videoSize(pictureWidth, pictureHeight, chosenWidth) {
  const shaped = (width) => ({ width, height: evenBelow(Math.round((width * pictureHeight) / pictureWidth)) })
  const largest = shaped(evenBelow(Math.min(chosenWidth, pictureWidth)))
  if (frameMacroblocksOf(largest) <= LEVEL_51_FRAME_MACROBLOCKS) return largest
  // Narrowed a macroblock at a time until the frame fits.
  const narrowed = Array.from({ length: Math.ceil(largest.width / MACROBLOCK_PIXELS) }, (_, steps) =>
    shaped(largest.width - (steps + 1) * MACROBLOCK_PIXELS))

  return narrowed.find((size) => frameMacroblocksOf(size) <= LEVEL_51_FRAME_MACROBLOCKS)
}

function frameMacroblocksOf(size) {
  return Math.ceil(size.width / MACROBLOCK_PIXELS) * Math.ceil(size.height / MACROBLOCK_PIXELS)
}

/**
 * The codec string for the lowest H.264 level that holds this video, such as "avc1.640028" for
 * High at level 4.0. Null when no level does.
 */
export function h264Codec(width, height, framesPerSecond, bitrate) {
  const frameMacroblocks = Math.ceil(width / MACROBLOCK_PIXELS) * Math.ceil(height / MACROBLOCK_PIXELS)
  const longestSideMacroblocks = Math.ceil(Math.max(width, height) / MACROBLOCK_PIXELS)
  const fits = (candidate) =>
    frameMacroblocks <= candidate.frameMacroblocks &&
    // A side may not exceed the square root of eight times the frame limit (A.3.1 f and g).
    longestSideMacroblocks <= Math.sqrt(8 * candidate.frameMacroblocks) &&
    frameMacroblocks * framesPerSecond <= candidate.macroblocksPerSecond &&
    bitrate <= candidate.highProfileKbps * 1000
  const lowest = H264_LEVELS.find(fits)
  if (!lowest) return null

  return `avc1.${HIGH_PROFILE}${lowest.level.toString(16).padStart(2, '0')}`
}

function evenBelow(pixels) {
  return Math.floor(pixels / 2) * 2
}
