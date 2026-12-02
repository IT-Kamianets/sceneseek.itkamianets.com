import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Component, effect, inject, signal } from '@angular/core';
import { PLATFORM_ID } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { CanonicalService } from '@wawjs/ngx-default';
import { LanguageService } from '@wawjs/ngx-translate';
import { ThemeService } from '@wawjs/ngx-ui';
import { environment } from '../environments/environment';
import { BottomNavComponent } from './layouts/bottom-nav/bottom-nav.component';
import { AuthPromptComponent } from './layouts/auth-prompt/auth-prompt.component';
import { TopbarComponent } from './layouts/topbar/topbar.component';
import { FirebaseAuthService } from './feature/firebase-auth/firebase-auth.service';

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
						<img class="native-intro__logo" src="/sceneseek-logo.jpg" alt="" />
					</div>
					<div class="native-intro__wordmark">SceneSeek</div>
					<div class="native-intro__tagline">FIND <i>·</i> SEARCH <i>·</i> CREATE</div>
				</div>
			</div>
		}
		<div class="app-frame flex min-h-[100dvh]">
			<div class="flex min-w-0 flex-1 flex-col">
				<app-topbar />
				<main class="flex-1 pb-28">
					<router-outlet />
				</main>
			</div>
			<app-bottom-nav />
			<app-auth-prompt />
		</div>
	`,
})
export class App {
	protected readonly showNativeIntro = signal(false);
	private readonly _canonicalService = inject(CanonicalService);
	private readonly _document = inject(DOCUMENT);
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _languageService = inject(LanguageService);
	private readonly _themeService = inject(ThemeService);
	private readonly _firebaseAuth = inject(FirebaseAuthService);

	constructor() {
		if (isPlatformBrowser(this._platformId) && Capacitor.isNativePlatform()) {
			this.showNativeIntro.set(true);
			window.setTimeout(() => this.showNativeIntro.set(false), 2400);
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
}
