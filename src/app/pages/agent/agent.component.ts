import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslateDirective } from '@wawjs/ngx-translate';
import { SceneSeekAgentService } from '../../feature/agent/agent.service';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';
import { SearchHistoryService } from '../../feature/search-history/search-history.service';
import { SavedScenesService, type SavedScene } from '../../feature/saved-scenes/saved-scenes.service';
import type { CommonsVideo } from '../../feature/wikimedia-commons/wikimedia-commons.service';

interface AgentMessage {
	id: number;
	role: 'user' | 'assistant';
	text: string;
	videos?: CommonsVideo[];
}

@Component({
	selector: 'app-agent',
	imports: [RouterLink, TranslateDirective],
	templateUrl: './agent.component.html',
	styleUrl: './agent.component.scss',
})
export class AgentComponent {
	protected readonly auth = inject(FirebaseAuthService);
	protected readonly agent = inject(SceneSeekAgentService);
	protected readonly savedScenes = inject(SavedScenesService);
	protected readonly prompt = signal('');
	protected readonly messages = signal<AgentMessage[]>([]);
	protected readonly pending = signal(false);
	protected readonly errorMessage = signal('');
	private _nextMessageId = 0;
	private readonly _searchHistory = inject(SearchHistoryService);

	constructor() {
		void this.auth.waitUntilReady();
	}

	protected onPromptChange(event: Event) {
		this.prompt.set((event.target as HTMLTextAreaElement).value);
	}

	protected async onSubmit(event: Event) {
		event.preventDefault();
		const message = this.prompt().trim();
		if (!message || this.pending()) return;
		if (!this.auth.user()) {
			this.errorMessage.set('Sign in to use the SceneSeek agent.');
			return;
		}

		this.errorMessage.set('');
		this.prompt.set('');
		this.messages.update((current) => [...current, this._message('user', message)]);
		this.pending.set(true);
		try {
			const result = await this.agent.search(message);
			void this._searchHistory.record({
				query: message,
				durationFilter: 'any',
				orientationFilter: 'any',
				qualityFilter: 'any',
				sortOrder: 'relevance',
				category: 'for-you',
				inputMethod: 'text',
				hasImage: false,
			}).catch(() => undefined);
			this.messages.update((current) => [
				...current,
				this._message('assistant', result.message, result.videos),
			]);
		} catch (error) {
			this.errorMessage.set(
				error instanceof Error
					? error.message
					: 'The SceneSeek agent could not complete the search.',
			);
		} finally {
			this.pending.set(false);
		}
	}

	protected toggleSaved(video: CommonsVideo) {
		const scene: SavedScene = {
			...video,
			provider: 'Wikimedia Commons',
			videoMimeType: video.videoMimeType,
		};
		void this.savedScenes.toggle(scene);
	}

	private _message(role: AgentMessage['role'], text: string, videos?: CommonsVideo[]): AgentMessage {
		return { id: this._nextMessageId++, role, text, ...(videos?.length ? { videos } : {}) };
	}
}
