import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Component, effect, inject, signal } from '@angular/core';
import { PLATFORM_ID } from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { CanonicalService } from '@wawjs/ngx-default';
import { LanguageService } from '@wawjs/ngx-translate';
import { ThemeService } from '@wawjs/ngx-ui';
import { environment } from '../environments/environment';
import { BottomNavComponent } from './layouts/bottom-nav/bottom-nav.component';
import { AuthPromptComponent } from './layouts/auth-prompt/auth-prompt.component';
import { TopbarComponent } from './layouts/topbar/topbar.component';
import { FirebaseAuthService } from './feature/firebase-auth/firebase-auth.service';
import { filter, take } from 'rxjs';

@Component({
	selector: 'app-root',
	imports: [RouterOutlet, TopbarComponent, BottomNavComponent, AuthPromptComponent],
	styleUrl: './app.component.scss',
	template: `
		@if (showNativeIntro()) {
			<div class="native-intro" aria-hidden="true">
				<div class="native-intro__glow"></div>
				<div class="native-intro__content">
					<div class="native-intro__logo-wrap">
						<span class="native-intro__spark">✦</span>
						<img class="native-intro__logo" src="/sceneseek-splash-mark.png" alt="" />
					</div>
					<div class="native-intro__wordmark">SceneSeek</div>
					<div class="native-intro__tagline">FIND <i>·</i> SEARCH <i>·</i> CREATE</div>
				</div>
			</div>
		}
		<div class="app-frame flex min-h-[100dvh]">
			<div class="flex min-w-0 flex-1 flex-col">
				@if (!isFullScreenFlow()) { <app-topbar /> }
				<main class="min-w-0 flex-1" [class.pb-28]="!isFullScreenFlow()">
					<router-outlet />
				</main>
			</div>
			@if (!isFullScreenFlow()) { <app-bottom-nav /> }
			<app-auth-prompt />
		</div>
	`,
})
export class App {
	protected readonly showNativeIntro = signal(false);
	protected readonly isFullScreenFlow = signal(false);
	private readonly _canonicalService = inject(CanonicalService);
	private readonly _document = inject(DOCUMENT);
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _languageService = inject(LanguageService);
	private readonly _themeService = inject(ThemeService);
	private readonly _firebaseAuth = inject(FirebaseAuthService);
	private readonly _router = inject(Router);

	constructor() {
		this._syncFullScreenFlow();
		this._router.events
			.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
			.subscribe(() => this._syncFullScreenFlow());

		if (isPlatformBrowser(this._platformId) && Capacitor.isNativePlatform()) {
			void CapacitorApp.addListener('backButton', ({ canGoBack }) => {
				const currentUrl = this._router.url;
				if (currentUrl.startsWith('/welcome')) {
					if (currentUrl.includes('step=interests')) {
						void this._router.navigateByUrl('/welcome', { replaceUrl: true });
					}
					return;
				}

				if (canGoBack) {
					window.history.back();
					return;
				}

				if (currentUrl.startsWith('/auth/')) {
					void this._router.navigateByUrl('/welcome');
					return;
				}

				if (currentUrl !== '/') {
					void this._router.navigateByUrl('/');
				}
			}).catch(() => undefined);

			this.showNativeIntro.set(true);
			window.setTimeout(() => this.showNativeIntro.set(false), 2400);
			const openFirstRun = () => {
				let isComplete = false;
				try {
					isComplete = window.localStorage.getItem('sceneseek.native-onboarding.v2') === 'complete';
				} catch {
					// Keep onboarding available if local storage cannot be read.
				}
				if (!isComplete && this._router.url === '/') {
					void this._router.navigateByUrl('/welcome', { replaceUrl: true });
				}
			};
			if (this._router.navigated) {
				openFirstRun();
			} else {
				this._router.events
					.pipe(
						filter((event): event is NavigationEnd => event instanceof NavigationEnd),
						take(1),
					)
					.subscribe(openFirstRun);
			}
		}
		this._canonicalService.initialize();
		this._themeService.init();
		void this._firebaseAuth.initialize();
		effect(() => {
			const isDark = this._themeService.mode() !== 'light';
			if (isPlatformBrowser(this._platformId) && Capacitor.isNativePlatform()) {
				void SystemBars.setStyle({
					style: isDark ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
				}).catch(() => undefined);
			}
		});

		effect(() => {
			const language = this._languageService.language();
			const htmlLang =
				environment.languages.find((item) => item.code === language)?.htmlLang ?? language;

			if (htmlLang) {
				this._document.documentElement.lang = htmlLang;
			}
		});
	}

	private _syncFullScreenFlow() {
		const path = this._router.url.split('?')[0];
		let firstRunPending = false;
		if (isPlatformBrowser(this._platformId) && Capacitor.isNativePlatform() && path === '/') {
			try {
				firstRunPending = window.localStorage.getItem('sceneseek.native-onboarding.v2') !== 'complete';
			} catch {
				firstRunPending = true;
			}
		}
		this.isFullScreenFlow.set(path === '/welcome' || path.startsWith('/auth/') || firstRunPending);
	}
}
