import { Option } from 'effect'
import {
  Command,
  expectNoOutMessage,
  expectOutMessage,
  given,
  message,
  model,
  story,
} from 'foldkit/story'
import { modifyFields } from 'foldkit/struct'
import { describe, expect, test } from 'vitest'

import { LinkShare } from '../shareLink'
import { MAX_COUNT_IN_SECONDS } from '../shared/domain'
import {
  Message,
  OutMessage,
  RecorderForm,
  SaveRecorderSettings,
  SharePublicPage,
  init,
  update,
} from './settings'

const withCountIn = (countInSeconds: number) =>
  modifyFields(init().model, {
    recorder: () =>
      RecorderForm.Editing({ countInSeconds, maybeNotice: Option.none() }),
  })

describe('setup count-in', () => {
  test('changing the count-in saves it and tells the recorder', () => {
    story(
      update,
      given(withCountIn(3)),
      message(Message.SelectedCountIn({ seconds: 4 })),
      model(saving => {
        expect(saving.recorder).toEqual(
          RecorderForm.Saving({
            countInSeconds: 4,
            previousCountInSeconds: 3,
          }),
        )
      }),
      Command.resolve(
        SaveRecorderSettings,
        Message.SucceededSaveRecorderSettings({
          settings: { countInSeconds: 4 },
        }),
      ),
      expectOutMessage(
        OutMessage.SavedRecorderSettings({ settings: { countInSeconds: 4 } }),
      ),
      model(saved => {
        expect(saved.recorder).toEqual(
          RecorderForm.Editing({
            countInSeconds: 4,
            maybeNotice: Option.some('Saved'),
          }),
        )
      }),
    )
  })

  test('a failed save puts the previous count-in back', () => {
    story(
      update,
      given(withCountIn(3)),
      message(Message.SelectedCountIn({ seconds: 0 })),
      Command.resolve(
        SaveRecorderSettings,
        Message.FailedSaveRecorderSettings({ reason: 'No connection.' }),
      ),
      expectNoOutMessage(),
      model(failed => {
        expect(failed.recorder).toEqual(
          RecorderForm.Editing({
            countInSeconds: 3,
            maybeNotice: Option.some('No connection.'),
          }),
        )
      }),
    )
  })

  test('the count-in stays between off and the maximum', () => {
    story(
      update,
      given(withCountIn(MAX_COUNT_IN_SECONDS)),
      message(Message.SelectedCountIn({ seconds: MAX_COUNT_IN_SECONDS + 1 })),
      Command.expectNone(),
    )
    story(
      update,
      given(withCountIn(0)),
      message(Message.SelectedCountIn({ seconds: -1 })),
      Command.expectNone(),
    )
  })
})

describe('setup share public page', () => {
  test('copying the link says so', () => {
    story(
      update,
      given(init().model),
      message(Message.ClickedSharePublicPage()),
      model(sharing => {
        expect(sharing.publicLink).toEqual(LinkShare.Sharing())
      }),
      Command.resolve(
        SharePublicPage,
        Message.CompletedSharePublicPage({ outcome: 'Copied' }),
      ),
      model(copied => {
        expect(copied.publicLink).toEqual(LinkShare.Copied())
      }),
    )
  })

  test('sharing or closing the share sheet goes back to the button', () => {
    story(
      update,
      given(init().model),
      message(Message.ClickedSharePublicPage()),
      Command.resolve(
        SharePublicPage,
        Message.CompletedSharePublicPage({ outcome: 'Cancelled' }),
      ),
      model(cancelled => {
        expect(cancelled.publicLink).toEqual(LinkShare.Idle())
      }),
    )
  })

  test('a failed copy explains itself', () => {
    story(
      update,
      given(init().model),
      message(Message.ClickedSharePublicPage()),
      Command.resolve(
        SharePublicPage,
        Message.FailedSharePublicPage({ reason: 'Couldn’t copy the link.' }),
      ),
      model(failed => {
        expect(failed.publicLink).toEqual(
          LinkShare.Failed({ reason: 'Couldn’t copy the link.' }),
        )
      }),
    )
  })

  test('a second click while sharing does nothing', () => {
    story(
      update,
      given(
        modifyFields(init().model, { publicLink: () => LinkShare.Sharing() }),
      ),
      message(Message.ClickedSharePublicPage()),
      Command.expectNone(),
    )
  })
})
