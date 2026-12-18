// SPDX-FileCopyrightText: Copyright (C) 2026 Mauker and the Bespok3d contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page: choosing the pictures, the video's settings, making it, and handing it back. The work
// itself is in the modules it imports; this file only connects them to what is on the screen.

import { VideoNotMade, encodedVideo, openPicture, reasonEncoderCannot } from './frame_encoding.mjs'
import { mp4FileParts } from './mp4_file.mjs'
import {
  cannotEncodeSentence, picturesSentence, planSentence, resultSentence, setAsideLines, shapeNote,
} from './plan_wording.mjs'
import { HANDOFF_KINDS, HandoffRefused, OPENED_BY_PRINTER, handoffReceiver } from './printer_handoff.mjs'
import { isLaidOutAsKnown } from './raw_preview.mjs'
import { picturesInShootingOrder, withRawLayoutsChecked } from './shooting_order.mjs'
import { videoPlan } from './video_plan.mjs'

const MILLISECONDS_PER_SECOND = 1000

const screen = {
  unsupported: document.getElementById('unsupported'),
  dropZone: document.getElementById('drop-zone'),
  pictureFiles: document.getElementById('picture-files'),
  pictureFolder: document.getElementById('picture-folder'),
  picturesSummary: document.getElementById('pictures-summary'),
  setAside: document.getElementById('set-aside'),
  videoCard: document.getElementById('video-card'),
  framesPerSecond: document.getElementById('frames-per-second'),
  videoSize: document.getElementById('video-size'),
  endHoldSeconds: document.getElementById('end-hold-seconds'),
  planSentence: document.getElementById('plan-sentence'),
  planProblem: document.getElementById('plan-problem'),
  makeVideo: document.getElementById('make-video'),
  makingCard: document.getElementById('making-card'),
  progressBar: document.getElementById('progress-bar'),
  progressLine: document.getElementById('progress-line'),
  stopMaking: document.getElementById('stop-making'),
  resultCard: document.getElementById('result-card'),
  resultVideo: document.getElementById('result-video'),
  resultSentence: document.getElementById('result-sentence'),
  resultNotes: document.getElementById('result-notes'),
  downloadVideo: document.getElementById('download-video'),
  videoProblem: document.getElementById('video-problem'),
  toolVersion: document.getElementById('tool-version'),
}

const chosen = { pictures: [], pictureWidth: 0, pictureHeight: 0, videoAddress: null, making: null }

sayIfBrowserCannot()
screen.pictureFiles.addEventListener('change', () => takePictures([...screen.pictureFiles.files]))
screen.pictureFolder.addEventListener('change', () => takePictures([...screen.pictureFolder.files]))
listenForDrops()
listenForPrinter()
;[screen.framesPerSecond, screen.videoSize, screen.endHoldSeconds].forEach((setting) =>
  setting.addEventListener('input', () => showPlan()))
screen.makeVideo.addEventListener('click', () => makeVideo())
screen.stopMaking.addEventListener('click', () => chosen.making?.abort())

function sayIfBrowserCannot() {
  const hasEncoder = 'VideoEncoder' in window && 'OffscreenCanvas' in window
  const missing = cannotEncodeSentence(window.isSecureContext, hasEncoder)
  if (missing) showText(screen.unsupported, missing)
}

async function takePictures(files) {
  const { pictures, setAside } = await withRawLayoutsChecked(picturesInShootingOrder(files), isLaidOutAsKnown)
  showSetAside(setAside)
  hide(screen.resultCard, screen.videoProblem)
  chosen.pictures = pictures
  if (pictures.length === 0) {
    showText(screen.picturesSummary, picturesSentence(pictures, 0, 0))
    hide(screen.videoCard)

    return
  }
  const firstShape = await shapeOfFirstPicture(pictures[0])
  if (!firstShape) return
  chosen.pictureWidth = firstShape.width
  chosen.pictureHeight = firstShape.height
  showText(screen.picturesSummary, picturesSentence(pictures, firstShape.width, firstShape.height))
  screen.videoCard.hidden = false
  await showPlan()
}

async function shapeOfFirstPicture(picture) {
  try {
    const opened = await openPicture(picture)
    const shape = { width: opened.width, height: opened.height }
    opened.close()

    return shape
  } catch (failure) {
    showText(screen.picturesSummary, failure.message)
    hide(screen.videoCard)

    return null
  }
}

function showSetAside(setAside) {
  const lines = setAsideLines(setAside)
  screen.setAside.replaceChildren(...lines.map((line) => listItem(line)))
  screen.setAside.hidden = lines.length === 0
}

function currentPlan() {
  return videoPlan({
    pictureCount: chosen.pictures.length,
    pictureWidth: chosen.pictureWidth,
    pictureHeight: chosen.pictureHeight,
    size: screen.videoSize.value,
    framesPerSecond: wholeNumberWithin(screen.framesPerSecond, 1, 60),
    endHoldSeconds: numberWithin(screen.endHoldSeconds, 0, 10),
  })
}

async function showPlan() {
  const plan = currentPlan()
  screen.planSentence.textContent = planSentence(plan, chosen.pictures.length)
  const reason = await reasonEncoderCannot(plan)
  screen.planProblem.textContent = reason ?? ''
  screen.planProblem.hidden = reason === null
  screen.makeVideo.disabled = reason !== null || chosen.making !== null
}

async function makeVideo() {
  const plan = currentPlan()
  chosen.making = new AbortController()
  startMaking()
  const startedAt = performance.now()
  try {
    const encoded = await encodedVideo({
      pictures: chosen.pictures,
      plan,
      onPictureEncoded: (picturesDone) => showProgress(picturesDone),
      cancelled: chosen.making.signal,
    })
    const fileParts = mp4FileParts({ ...plan, avcConfiguration: encoded.avcConfiguration, samples: encoded.samples })
    showVideo(new Blob(fileParts, { type: 'video/mp4' }), plan, encoded.picturesOfAnotherShape, startedAt)
  } catch (failure) {
    showText(screen.videoProblem, failureSentence(failure))
  } finally {
    chosen.making = null
    hide(screen.makingCard)
    screen.makeVideo.disabled = false
  }
}

function startMaking() {
  hide(screen.resultCard, screen.videoProblem)
  screen.makeVideo.disabled = true
  screen.makingCard.hidden = false
  showProgress(0)
}

function showProgress(picturesDone) {
  const total = chosen.pictures.length
  screen.progressBar.style.width = `${(100 * picturesDone) / total}%`
  screen.progressLine.textContent = picturesDone < total
    ? `Picture ${picturesDone + 1} of ${total}`
    : 'Holding the last picture and finishing the file'
}

function showVideo(video, plan, picturesOfAnotherShape, startedAt) {
  if (chosen.videoAddress) URL.revokeObjectURL(chosen.videoAddress)
  chosen.videoAddress = URL.createObjectURL(video)
  screen.resultVideo.src = chosen.videoAddress
  screen.downloadVideo.href = chosen.videoAddress
  const makingSeconds = (performance.now() - startedAt) / MILLISECONDS_PER_SECOND
  screen.resultSentence.textContent = resultSentence(plan, video.size, makingSeconds)
  const note = shapeNote(picturesOfAnotherShape)
  screen.resultNotes.textContent = note ?? ''
  screen.resultNotes.hidden = note === null
  screen.resultCard.hidden = false
}

// A failure the page expected says itself; anything else is said with what the browser reported,
// so it can be passed on in a bug report.
function failureSentence(failure) {
  if (failure instanceof VideoNotMade) return failure.message

  return `The video could not be made: ${failure.name}: ${failure.message}`
}

function listenForDrops() {
  screen.dropZone.addEventListener('dragover', (event) => {
    event.preventDefault()
    screen.dropZone.classList.add('over')
  })
  screen.dropZone.addEventListener('dragleave', () => screen.dropZone.classList.remove('over'))
  screen.dropZone.addEventListener('drop', async (event) => {
    event.preventDefault()
    screen.dropZone.classList.remove('over')
    const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry()).filter(Boolean)
    const nestedFiles = await Promise.all(entries.map((entry) => filesUnder(entry)))
    await takePictures(nestedFiles.flat())
  })
}

// Opened by a printer's page with OPENED_BY_PRINTER: say so to the tab that opened this one, then
// take the pictures it sends, from that tab only (printer_handoff.mjs has the rest of the talk).
// Saying ready carries nothing but this page's version, so it goes to whatever the opener is.
function listenForPrinter() {
  if (!window.opener || window.location.hash !== OPENED_BY_PRINTER) return
  const receiver = handoffReceiver()
  window.addEventListener('message', (event) => {
    if (event.source !== window.opener) return
    takeFromPrinter(receiver, event)
  })
  showText(screen.picturesSummary, 'Waiting for the pictures from the printer.')
  window.opener.postMessage({ kind: HANDOFF_KINDS.ready, version: screen.toolVersion.textContent }, '*')
}

async function takeFromPrinter(receiver, event) {
  try {
    const step = receiver.take(event.data, event.origin)
    if (step?.step === 'complete') {
      await takePictures(step.files)

      return
    }
    if (step) showText(screen.picturesSummary, `Receiving ${step.folder} from the printer: ${step.count ?? 0} of ${step.expected} pictures.`)
  } catch (refusal) {
    if (!(refusal instanceof HandoffRefused)) throw refusal
    showText(screen.picturesSummary, refusal.message)
    hide(screen.videoCard)
  }
}

// A dropped folder is read whole, folders inside it too (a camera card keeps DCIM/100NCD3100/...).
async function filesUnder(entry) {
  if (entry.isFile) return [await new Promise((found, failed) => entry.file(found, failed))]
  const children = await allEntriesOf(entry.createReader())
  const nestedFiles = await Promise.all(children.map((child) => filesUnder(child)))

  return nestedFiles.flat()
}

// A folder reader hands its entries over in batches until it hands over none.
async function allEntriesOf(folderReader) {
  const batch = await new Promise((found, failed) => folderReader.readEntries(found, failed))
  if (batch.length === 0) return []

  return [...batch, ...(await allEntriesOf(folderReader))]
}

function wholeNumberWithin(input, lowest, highest) {
  return Math.round(numberWithin(input, lowest, highest))
}

function numberWithin(input, lowest, highest) {
  const typed = Number(input.value)
  if (!Number.isFinite(typed)) return lowest

  return Math.min(highest, Math.max(lowest, typed))
}

function showText(element, text) {
  element.textContent = text
  element.hidden = false
}

function hide(...elements) {
  elements.forEach((element) => {
    element.hidden = true
  })
}

function listItem(text) {
  const item = document.createElement('li')
  item.textContent = text

  return item
}
