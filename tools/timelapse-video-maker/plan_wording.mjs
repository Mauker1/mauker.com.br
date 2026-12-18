// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The sentences the page says about the pictures and the video, kept apart from the page so they
// can be tested without a browser.

// Where the tool is published. A browser makes videos only on an https page or on the computer's
// own (localhost): the same page served from a printer, over plain http, has no encoder
// (measured in Chrome, 2026-12-05), so that is where to send someone who opened it there.
export const PUBLISHED_TOOL_ADDRESS = 'https://mauker.com.br/tools/timelapse-video-maker/'

/** Null when the page can make videos, otherwise what stops it and what to do instead. */
export function cannotEncodeSentence(isSecurePage, hasEncoder) {
  if (!isSecurePage) {
    return 'This page was opened over plain http, and browsers make videos only on an https page '
      + `or on this computer's own. Open the video tool at ${PUBLISHED_TOOL_ADDRESS} instead.`
  }
  if (!hasEncoder) {
    return 'This browser cannot make videos here (it has no WebCodecs). Chrome, Edge or Safari on a '
      + 'computer can; until then, the guide has a one-line ffmpeg command that does the same.'
  }

  return null
}

export function picturesSentence(pictures, pictureWidth, pictureHeight) {
  const count = pictures.length
  if (count === 0) return 'No pictures among the files chosen.'
  const range = count === 1 ? pictures[0].name : `${pictures[0].name} to ${pictures.at(-1).name}`

  return `${count} ${count === 1 ? 'picture' : 'pictures'}, ${range}, ${pictureWidth} x ${pictureHeight}.`
}

/** One line per reason, so a card of raw files beside the JPEGs is one line, not hundreds. */
export function setAsideLines(setAside) {
  const byReason = Map.groupBy(setAside, (file) => file.reason)

  return [...byReason].map(([reason, files]) => {
    const which = files.length === 1 ? files[0].name : `${files.length} files (${files[0].name} and others)`

    return `Set aside: ${which}, ${reason}`
  })
}

export function planSentence(plan, pictureCount) {
  const pictures = `${pictureCount} ${pictureCount === 1 ? 'picture' : 'pictures'} at ${plan.framesPerSecond} a second`
  const size = `${plan.width} x ${plan.height}`
  if (plan.holdFrames === 0) return `${pictures}: ${seconds(plan.seconds)}, ${size}.`
  const holdSeconds = plan.holdFrames / plan.framesPerSecond

  return `${pictures}: ${seconds(plan.picturesSeconds)}, then the last picture for ${seconds(holdSeconds)}: `
    + `${seconds(plan.seconds)} in all, ${size}.`
}

export function resultSentence(plan, fileBytes, makingSeconds) {
  return `${seconds(plan.seconds)}, ${plan.width} x ${plan.height}, ${plan.framesPerSecond} frames a second, `
    + `${megabytes(fileBytes)}. Made in ${seconds(makingSeconds, 0)}.`
}

export function shapeNote(picturesOfAnotherShape) {
  const count = picturesOfAnotherShape.length
  if (count === 0) return null
  const which = count === 1 ? picturesOfAnotherShape[0] : `${count} pictures (${picturesOfAnotherShape[0]} and others)`

  return `${which} had another shape than the first, so ${count === 1 ? 'it is' : 'they are'} shown whole with black bars rather than stretched.`
}

function seconds(value, decimals = 1) {
  return `${value.toFixed(decimals)} s`
}

function megabytes(bytes) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}
