import { describe, expect, it } from 'vitest';
import { isAutomaticMediaTitle, mediaDisplayTitle, meaningfulMediaMetadataTitle, shouldPublishMediaTitle } from '../src/media/mediaTitle';
import { SeasonQueueImport } from '../src/media/episodeSeason';
import type { RoomQueueItem } from '../src/types/watch';

const episode = 'https://nl03.werkecdn.me/s/private-token/greys.anatomy.2005-nf19/s14e07_720.mp4?signature=hidden';

describe('media display titles', () => {
  it('preserves actual metadata and custom episode names without translation or filename cleanup', () => {
    expect(mediaDisplayTitle({ title: 'Grey’s Anatomy — Who Lives, Who Dies, Who Tells Your Story', mediaUrl: episode }))
      .toBe('Grey’s Anatomy — Who Lives, Who Dies, Who Tells Your Story');
    expect(mediaDisplayTitle({ title: 'My.Movie.mp4', mediaUrl: 'https://v.example/My.Movie.mp4' })).toBe('My.Movie.mp4');
    expect(mediaDisplayTitle({ title: 'Смотреть', mediaUrl: episode })).toBe('Смотреть');
  });
  it('replaces raw URL/generated episode labels with a readable series fallback, not an invented episode name', () => {
    expect(mediaDisplayTitle({ title: episode, mediaUrl: episode })).toBe('Greys Anatomy · S14E07');
    expect(mediaDisplayTitle({ title: 'S14 E07', mediaUrl: episode })).toBe('Greys Anatomy · S14E07');
    expect(mediaDisplayTitle({ mediaUrl: 'https://v.example/media/Arrival.2016.1080p.WEB-DL.x264.mp4?token=secret' })).toBe('Arrival 2016');
  });
  it('never displays signed query, opaque token or generic parent folder as a title', () => {
    expect(mediaDisplayTitle({ mediaUrl: 'https://v.example/pub/s02e03_720.mp4?token=secret' })).toBe('S02E03');
    expect(mediaDisplayTitle({ mediaUrl: 'https://v.example/397651bffbd02b5fc2ae9bad93ca5fa7' }, 'Video')).toBe('Video');
    expect(mediaDisplayTitle({ mediaUrl: 'blob:https://watch.net.ru/private-uuid' }, 'Video')).toBe('Video');
    expect(mediaDisplayTitle({ mediaUrl: 'file:///films/%D0%9B%D0%B5%D1%82%D0%BE.mp4' })).toBe('Лето');
  });
  it('only automatic canonical titles can be upgraded', () => {
    expect(isAutomaticMediaTitle('S14E07', episode)).toBe(true);
    expect(shouldPublishMediaTitle({ title: episode, mediaUrl: episode }, 'Real movie title')).toBe(true);
    expect(shouldPublishMediaTitle({ title: 'S14 E07', mediaUrl: episode }, 'Real episode title')).toBe(true);
    expect(shouldPublishMediaTitle({ title: 'My.Movie.mp4', mediaUrl: 'https://v.example/My.Movie.mp4' }, 'Embedded title')).toBe(false);
    expect(shouldPublishMediaTitle({ title: 'Custom', mediaUrl: episode }, 'Embedded title')).toBe(false);
  });
  it('rejects placeholder URL or generated metadata while keeping numeric movie names valid', () => {
    for (const title of ['https://media.example/signed.mp4?token=private', 'blob:https://watch.net.ru/id', 'S14E07', 'S14 E07', 'Unknown', 'Untitled', 'Video', 'Видео без названия']) {
      expect(meaningfulMediaMetadataTitle(title)).toBeNull();
      expect(shouldPublishMediaTitle({ title: episode, mediaUrl: episode }, title)).toBe(false);
    }
    expect(meaningfulMediaMetadataTitle('1984')).toBe('1984');
    expect(shouldPublishMediaTitle({ title: episode, mediaUrl: episode }, '1984')).toBe(true);
    expect(meaningfulMediaMetadataTitle('x'.repeat(501))).toBeNull();
    // Candidate filtering must not reinterpret an explicit canonical title.
    expect(mediaDisplayTitle({ title: 'Video', mediaUrl: episode })).toBe('Video');
  });
  it('season reconciliation never overwrites an actual title from Lampa or another client', () => {
    const queue: RoomQueueItem[] = [{ id: 'seven', sourceType: 'url', mediaUrl: episode, title: 'Actual episode name', addedAt: 0 }];
    const importer = new SeasonQueueImport([{ mediaUrl: episode, title: 'S14 E07' }]);
    expect(importer.next('room', queue)).toBeNull();
    expect(importer.complete).toBe(true);
    expect(queue[0].title).toBe('Actual episode name');
  });
});
