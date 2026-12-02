import { PLATFORM_ID, Service, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { SavedScene } from '../saved-scenes/saved-scenes.service';

interface VideoDownloaderPlugin {
	download(options: { url: string; fileName: string; mimeType: string }): Promise<{ downloadId: number }>;
}

const NativeVideoDownloader = registerPlugin<VideoDownloaderPlugin>('VideoDownloader');

@Service()
export class VideoDownloadService {
	private readonly _platformId = inject(PLATFORM_ID);
	readonly isDownloading = signal(false);
	readonly message = signal('');

	async download(scene: SavedScene, selectedUrl = scene.videoUrl) {
		if (!selectedUrl) {
			throw new Error('This scene does not have a downloadable video file.');
		}
		if (!isPlatformBrowser(this._platformId)) {
			throw new Error('Video downloads are available in the app or browser.');
		}

		this.isDownloading.set(true);
		this.message.set('');
		try {
			const fileName = this._fileName(scene, selectedUrl);
			const mimeType = this._mimeType(scene, selectedUrl);
			if (Capacitor.getPlatform() === 'android') {
				await NativeVideoDownloader.download({ url: selectedUrl, fileName, mimeType });
			} else {
				const link = document.createElement('a');
				link.href = selectedUrl;
				link.download = fileName;
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
				link.click();
			}
			this.message.set('Download started. Find the video in your Downloads folder.');
		} catch (error) {
			const detail = error instanceof Error ? error.message : '';
			this.message.set(detail || 'Could not start the download. Check your connection and try again.');
			throw error;
		} finally {
			this.isDownloading.set(false);
		}
	}

	private _fileName(scene: SavedScene, url: string) {
		const extension = this._mimeType(scene, url) === 'video/webm' ? '.webm' : '.mp4';
		const title = scene.title
			.normalize('NFKC')
			.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
			.replace(/\s+/gu, ' ')
			.trim()
			.slice(0, 96);
		return `${title || 'SceneSeek video'}${extension}`;
	}

	private _mimeType(scene: SavedScene, url: string) {
		return scene.videoMimeType === 'video/webm' || /\.webm(?:[?#]|$)/iu.test(url)
			? 'video/webm'
			: 'video/mp4';
	}
}
