// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pictures, in order, through the browser's own H.264 encoder (WebCodecs), into the encoded
// samples mp4_file.mjs writes out. Runs in the visitor's browser: nothing is sent anywhere.
//
// Each picture is opened, fitted onto a canvas of the video's size and handed to the encoder as one
// frame. A picture of another shape than the first is fitted whole, with black bars, rather than
// stretched, and counted so the page can say so. The last picture is then repeated for the end hold,
// at the same frame rate, so the video stays at one constant rate for editors and upload sites.
//
// A picture that cannot be opened stops the video, naming the file: a gap in a timelapse is a
// mistake to be seen, not one to be smoothed over.

// How many frames may wait in the encoder before the next picture is opened. Enough to keep it
// busy, few enough that a few hundred camera pictures never sit decoded in memory at once.
const FRAMES_WAITING_AT_MOST = 4
const WAIT_FOR_ENCODER_MS = 5

import { cannotEncodeSentence } from './plan_wording.mjs'
import { RawPreviewMissing, jpegInsideRaw } from './raw_preview.mjs'
import { isRawWithJpegInside } from './shooting_order.mjs'

export class VideoNotMade extends Error {}

/** What the encoder is asked for. Separate so the page can ask whether it is supported first. */
export function encoderConfiguration(plan) {
  return {
    codec: plan.codec,
    width: plan.width,
    height: plan.height,
    bitrate: plan.bitrate,
    framerate: plan.framesPerSecond,
    latencyMode: 'quality',
    avc: { format: 'avc' },
  }
}

/** Null when this browser can make this video, otherwise the sentence saying why it cannot. */
export async function reasonEncoderCannot(plan) {
  const missing = cannotEncodeSentence(globalThis.isSecureContext, 'VideoEncoder' in globalThis)
  if (missing) return missing
  if (plan.codec === null) return `No H.264 level holds a ${plan.width} x ${plan.height} video. Choose a smaller size.`
  const support = await VideoEncoder.isConfigSupported(encoderConfiguration(plan))
  if (support.supported) return null

  return `This browser's encoder cannot make a ${plan.width} x ${plan.height} H.264 video. Choose a smaller size.`
}

/**
 * @param {object} job
 * @param {File[]} job.pictures              in shooting order
 * @param {ReturnType<import('./video_plan.mjs').videoPlan>} job.plan
 * @param {(picturesDone: number) => void} job.onPictureEncoded
 * @param {AbortSignal} job.cancelled
 */
export async function encodedVideo(job) {
  const encoding = startEncoder(job.plan)
  const canvas = new OffscreenCanvas(job.plan.width, job.plan.height)
  const drawing = canvas.getContext('2d', { alpha: false })
  drawing.imageSmoothingQuality = 'high'
  const shapeOfFirst = { aspect: null }
  const picturesOfAnotherShape = []

  try {
    for (const [frameNumber, picture] of job.pictures.entries()) {
      refuseIfStopped(job.cancelled, encoding)
      const aspect = await drawPicture(drawing, picture)
      shapeOfFirst.aspect ??= aspect
      if (!sameShape(aspect, shapeOfFirst.aspect)) picturesOfAnotherShape.push(picture.name)
      await encodeCanvas(encoding, canvas, frameNumber, job.plan)
      job.onPictureEncoded(frameNumber + 1)
    }
    await holdLastPicture(encoding, canvas, job)
    await encoding.encoder.flush()
    refuseIfStopped(job.cancelled, encoding)
  } finally {
    if (encoding.encoder.state !== 'closed') encoding.encoder.close()
  }

  return { samples: encoding.samples, avcConfiguration: encoding.avcConfiguration, picturesOfAnotherShape }
}

function startEncoder(plan) {
  const encoding = { samples: [], avcConfiguration: null, failure: null, lastTimestamp: -1, encoder: null }
  encoding.encoder = new VideoEncoder({
    output: (chunk, metadata) => keepSample(encoding, chunk, metadata, plan),
    error: (failure) => {
      encoding.failure = failure
    },
  })
  encoding.encoder.configure(encoderConfiguration(plan))

  return encoding
}

function keepSample(encoding, chunk, metadata, plan) {
  const description = metadata?.decoderConfig?.description
  if (description && encoding.avcConfiguration === null) encoding.avcConfiguration = copiedBytes(description)
  // The file plays samples in the order they are stored; one that would have to be shown before an
  // earlier one (a B-frame) would play wrong, so it stops the video instead.
  if (chunk.timestamp <= encoding.lastTimestamp) {
    encoding.failure = new VideoNotMade('This browser\'s encoder reorders frames, which this page cannot write yet.')
  }
  encoding.lastTimestamp = chunk.timestamp
  const bytes = new Uint8Array(chunk.byteLength)
  chunk.copyTo(bytes)
  encoding.samples.push({ bytes, duration: plan.ticksPerFrame, isKeyframe: chunk.type === 'key' })
}

async function drawPicture(drawing, picture) {
  const opened = await openPicture(picture)
  const canvas = drawing.canvas
  const scale = Math.min(canvas.width / opened.width, canvas.height / opened.height)
  const fittedWidth = opened.width * scale
  const fittedHeight = opened.height * scale
  drawing.fillStyle = 'black'
  drawing.fillRect(0, 0, canvas.width, canvas.height)
  drawing.drawImage(opened, (canvas.width - fittedWidth) / 2, (canvas.height - fittedHeight) / 2, fittedWidth, fittedHeight)
  const aspect = opened.width / opened.height
  opened.close()

  return aspect
}

/** A picture opened the right way up (the camera's orientation tag is followed). */
export async function openPicture(picture) {
  const openable = isRawWithJpegInside(picture.name) ? await jpegInsideRawNamed(picture) : picture
  try {
    return await createImageBitmap(openable, { imageOrientation: 'from-image' })
  } catch {
    throw new VideoNotMade(`${picture.name} could not be opened as a picture. Check the file, or take it out and try again.`)
  }
}

async function jpegInsideRawNamed(rawFile) {
  try {
    return await jpegInsideRaw(rawFile)
  } catch (failure) {
    if (!(failure instanceof RawPreviewMissing)) throw failure
    throw new VideoNotMade(`${rawFile.name} could not be opened: ${failure.message} Export JPEGs from the raw files, or take it out.`)
  }
}

async function encodeCanvas(encoding, canvas, frameNumber, plan) {
  await roomInEncoder(encoding)
  const frame = new VideoFrame(canvas, {
    timestamp: Math.round(frameNumber * plan.microsecondsPerFrame),
    duration: Math.round(plan.microsecondsPerFrame),
  })
  encoding.encoder.encode(frame, { keyFrame: frameNumber % plan.keyframeEvery === 0 })
  frame.close()
}

// The canvas still holds the last picture, so each held frame is that picture again.
async function holdLastPicture(encoding, canvas, job) {
  const firstHeldFrame = job.pictures.length
  for (let frameNumber = firstHeldFrame; frameNumber < firstHeldFrame + job.plan.holdFrames; frameNumber += 1) {
    refuseIfStopped(job.cancelled, encoding)
    await encodeCanvas(encoding, canvas, frameNumber, job.plan)
  }
}

async function roomInEncoder(encoding) {
  while (encoding.encoder.encodeQueueSize > FRAMES_WAITING_AT_MOST && !encoding.failure) {
    await new Promise((resume) => setTimeout(resume, WAIT_FOR_ENCODER_MS))
  }
  if (encoding.failure) throw encoding.failure
}

function refuseIfStopped(cancelled, encoding) {
  if (encoding.failure) throw encoding.failure
  if (cancelled.aborted) throw new VideoNotMade('Stopped. No video was made.')
}

function sameShape(aspect, firstAspect) {
  return Math.abs(aspect - firstAspect) < 0.01
}

function copiedBytes(description) {
  const view = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description)

  return view.slice()
}
