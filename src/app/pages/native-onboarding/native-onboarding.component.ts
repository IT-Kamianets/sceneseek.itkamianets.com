import { Component, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslateDirective, TranslateService } from '@wawjs/ngx-translate';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';
import { SCENE_INTERESTS, UserPreferencesService, type SceneInterestId } from '../../feature/user-preferences/user-preferences.service';

@Component({
	selector: 'app-native-onboarding',
	imports: [RouterLink, TranslateDirective],
	templateUrl: './native-onboarding.component.html',
	styleUrl: './native-onboarding.component.scss',
})
export class NativeOnboardingComponent {
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _route = inject(ActivatedRoute);
	private readonly _router = inject(Router);
	private readonly _auth = inject(FirebaseAuthService);
	private readonly _preferences = inject(UserPreferencesService);
	private readonly _translate = inject(TranslateService);
	protected readonly isNative = isPlatformBrowser(this._platformId) && Capacitor.isNativePlatform();
	protected readonly auth = this._auth;
	protected readonly step = signal<'account' | 'interests'>(
		this._route.snapshot.queryParamMap.get('step') === 'interests' ? 'interests' : 'account',
	);
	protected readonly interests = SCENE_INTERESTS;
	protected readonly selected = signal<SceneInterestId[]>([]);
	protected readonly isBusy = signal(false);
	protected readonly error = signal('');
	protected readonly canContinue = computed(() => this.selected().length > 0);
	protected readonly returnUrl = '/welcome?step=interests';
	protected translateText(text: string): string { return this._translate.translate(text)(); }

	constructor() {
		if (isPlatformBrowser(this._platformId) && !this.isNative) {
			void this._router.navigateByUrl('/', { replaceUrl: true });
		}
	}

	protected async continueAsGuest() {
		await this._withBusy(async () => {
			await this._auth.ensureAnonymousUser();
			await this._showInterests();
		});
	}

	protected async continueWithGoogle() {
		await this._withBusy(async () => {
			await this._auth.signInWithGoogle();
			await this._showInterests();
		});
	}

	protected continueAsCurrentUser() {
		void this._showInterests();
	}

	protected toggleInterest(id: SceneInterestId) {
		this.selected.update((values) => values.includes(id) ? values.filter((value) => value !== id) : [...values, id]);
	}

	protected async finishOnboarding() {
		if (!this.canContinue()) return;
		await this._withBusy(async () => {
			this._preferences.saveLocally(this.selected());
			try {
				await this._preferences.saveInterests(this.selected());
			} catch {
				this._preferences.saveLocally(this.selected());
			}
			this._finish();
		});
	}

	protected async skipInterests() {
		await this._withBusy(async () => {
			if (this.selected().length) this._preferences.saveLocally(this.selected());
			this._finish();
		});
	}

	protected goBack() {
		this.error.set('');
		this.step.set('account');
		void this._router.navigate([], { relativeTo: this._route, queryParams: { step: null }, queryParamsHandling: 'merge', replaceUrl: true });
	}

	private async _showInterests() {
		this.step.set('interests');
		await this._router.navigate([], { relativeTo: this._route, queryParams: { step: 'interests' }, replaceUrl: true });
	}

	private _finish() {
		try { window.localStorage.setItem('sceneseek.native-onboarding.v1', 'complete'); } catch { /* best-effort first-run marker */ }
		void this._router.navigateByUrl('/', { replaceUrl: true });
	}

	private async _withBusy(action: () => Promise<void>) {
		if (this.isBusy()) return;
		this.isBusy.set(true);
		this.error.set('');
		try { await action(); }
		catch (error) { this.error.set(error instanceof Error ? error.message : 'Something went wrong. Please try again.'); }
		finally { this.isBusy.set(false); }
	}
}
