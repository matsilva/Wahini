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
import { MAX_COUNT_IN_SECONDS, type Profile } from '../shared/domain'
import {
  Message,
  OutMessage,
  PhotoChange,
  ProfileForm,
  RecorderForm,
  RemovePhoto,
  SaveProfile,
  SaveRecorderSettings,
  SharePublicPage,
  UploadPhoto,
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

const savedProfile: Profile = {
  name: 'The Wrens',
  tagline: 'Porch songs',
  bio: '',
  links: [{ label: '', url: 'https://instagram.com/wrens' }],
  maybePhotoUrl: Option.none(),
}

const withProfile = update(
  init().model,
  Message.SucceededLoadProfile({ profile: savedProfile }),
).model

const draftOf = (model: typeof withProfile) =>
  ProfileForm.match(model.profile, {
    Editing: ({ draft }) => draft,
    Saving: ({ draft }) => draft,
    Loading: () => {
      throw new Error('not loaded')
    },
    Failed: () => {
      throw new Error('not loaded')
    },
  })

describe('setup profile', () => {
  test('links can be added, filled in, moved up and removed, then saved', () => {
    story(
      update,
      given(withProfile),
      message(Message.ClickedAddLink()),
      message(Message.ChangedLinkUrl({ key: 1, value: 'wrens.bandcamp.com' })),
      message(Message.ChangedLinkLabel({ key: 1, value: 'Buy the record' })),
      message(Message.ClickedMoveLinkUp({ key: 1 })),
      model(edited => {
        expect(draftOf(edited).links).toEqual([
          { key: 1, label: 'Buy the record', url: 'wrens.bandcamp.com' },
          { key: 0, label: '', url: 'https://instagram.com/wrens' },
        ])
      }),
      message(Message.ClickedRemoveLink({ key: 0 })),
      message(Message.ChangedBio({ value: 'Three friends.' })),
      message(Message.SubmittedProfile()),
      model(saving => {
        expect(saving.profile._tag).toBe('Saving')
      }),
      Command.resolve(
        SaveProfile({
          profile: {
            name: 'The Wrens',
            tagline: 'Porch songs',
            bio: 'Three friends.',
            links: [{ label: 'Buy the record', url: 'wrens.bandcamp.com' }],
          },
        }),
        Message.SucceededSaveProfile({
          profile: {
            ...savedProfile,
            bio: 'Three friends.',
            links: [
              { label: 'Buy the record', url: 'https://wrens.bandcamp.com/' },
            ],
          },
        }),
      ),
      model(saved => {
        expect(draftOf(saved).links).toEqual([
          {
            key: 0,
            label: 'Buy the record',
            url: 'https://wrens.bandcamp.com/',
          },
        ])
        expect(saved.maybeSavedNotice).toEqual(
          Option.some('Saved · public page updated'),
        )
      }),
    )
  })

  test('a refused save keeps what was typed and says why', () => {
    story(
      update,
      given(withProfile),
      message(Message.ChangedLinkUrl({ key: 0, value: 'javascript:x' })),
      message(Message.SubmittedProfile()),
      Command.resolve(
        SaveProfile,
        Message.FailedSaveProfile({ reason: 'Link 1 isn’t a web address.' }),
      ),
      model(failed => {
        expect(draftOf(failed).links[0]?.url).toBe('javascript:x')
        expect(failed.maybeSavedNotice).toEqual(
          Option.some('Link 1 isn’t a web address.'),
        )
      }),
    )
  })

  test('a new photo is saved at once and keeps unsaved typing', () => {
    const file = new File([new Uint8Array([1])], 'band.jpg', {
      type: 'image/jpeg',
    })
    story(
      update,
      given(withProfile),
      message(Message.ChangedTagline({ value: 'Not saved yet' })),
      message(Message.SelectedPhotoFiles({ files: [file] })),
      model(uploading => {
        expect(uploading.photo).toEqual(PhotoChange.Uploading())
      }),
      Command.resolve(
        UploadPhoto({ file }),
        Message.SucceededUploadPhoto({
          profile: {
            ...savedProfile,
            maybePhotoUrl: Option.some('/api/photos/new'),
          },
        }),
      ),
      model(uploaded => {
        expect(uploaded.photo).toEqual(PhotoChange.Idle())
        expect(
          Option.flatMap(uploaded.savedProfile, saved => saved.maybePhotoUrl),
        ).toEqual(Option.some('/api/photos/new'))
        expect(draftOf(uploaded).tagline).toBe('Not saved yet')
      }),
    )
  })

  test('removing the photo can fail, and says so', () => {
    story(
      update,
      given(withProfile),
      message(Message.ClickedRemovePhoto()),
      Command.resolve(
        RemovePhoto,
        Message.FailedRemovePhoto({ reason: 'No connection.' }),
      ),
      model(failed => {
        expect(failed.photo).toEqual(
          PhotoChange.Failed({ reason: 'No connection.' }),
        )
      }),
    )
  })
})
