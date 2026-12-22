# Internationalization (i18n) & Language

> 독립 Rust 서버 적용 안내: 이 문서는 원본 Qwen Code의 언어 기능에 관한 참고 자료입니다. ChatEngine Rust는 한국어를 기본으로 사용하고 영어 응답만 추가로 허용합니다. 아래의 원본 Qwen 명령이나 언어 선호도는 Rust 서버의 응답 언어 정책을 변경하지 않습니다.

Qwen Code is built for multilingual workflows: it supports UI localization (i18n/l10n) in the CLI, lets you choose the assistant output language, and allows custom UI language packs.

## Overview

From a user point of view, Qwen Code’s “internationalization” spans multiple layers:

| Capability / Setting     | What it controls                                                       | Where stored                 |
| ------------------------ | ---------------------------------------------------------------------- | ---------------------------- |
| `/language ui`           | Terminal UI text (menus, system messages, prompts)                     | `~/.qwen/settings.json`      |
| `/language output`       | Language the AI responds in (an output preference, not UI translation) | `~/.qwen/output-language.md` |
| Custom UI language packs | Overrides/extends built-in UI translations                             | `~/.qwen/locales/*.js`       |

## UI Language

This is the CLI’s UI localization layer (i18n/l10n): it controls the language of menus, prompts, and system messages.

### Setting the UI Language

Use the `/language ui` command:

```bash
/language ui zh-CN    # Chinese
/language ui en-US    # English
/language ui ru-RU    # Russian
/language ui de-DE    # German
/language ui ja-JP    # Japanese
/language ui pt-BR    # Portuguese (Brazil)
/language ui fr-FR    # French
/language ui ca-ES    # Catalan
```

Aliases are also supported:

```bash
/language ui zh       # Chinese
/language ui en       # English
/language ui ru       # Russian
/language ui de       # German
/language ui ja       # Japanese
/language ui pt       # Portuguese
/language ui fr       # French
/language ui ca       # Catalan
```

### Auto-detection

On first startup, Qwen Code detects your system locale and sets the UI language automatically.

Detection priority:

1. `QWEN_CODE_LANG` environment variable
2. `LANG` environment variable
3. System locale via JavaScript Intl API
4. Default: English

## LLM Output Language

The LLM output language controls what language the AI assistant responds in, regardless of what language you type your questions in.

### How It Works

The LLM output language is controlled by a rule file at `~/.qwen/output-language.md`. This file is automatically included in the LLM's context during startup, instructing it to respond in the specified language.

### Auto-detection

On first startup, if no `output-language.md` file exists, Qwen Code automatically creates one based on your system locale. For example:

- System locale `zh` creates a rule for Chinese responses
- System locale `en` creates a rule for English responses
- System locale `ru` creates a rule for Russian responses
- System locale `de` creates a rule for German responses
- System locale `ja` creates a rule for Japanese responses
- System locale `pt` creates a rule for Portuguese responses
- System locale `fr` creates a rule for French responses
- System locale `ca` creates a rule for Catalan responses

### Manual Setting

Use `/language output <language>` to change:

```bash
/language output Chinese
/language output English
/language output Japanese
/language output German
```

Any language name works. The LLM will be instructed to respond in that language.

> [!note]
>
> After changing the output language, restart Qwen Code for the change to take effect.

### File Location

```
~/.qwen/output-language.md
```

## Configuration

### Via Settings Dialog

1. Run `/settings`
2. Find "Language" under General
3. Select your preferred UI language

### Via Environment Variable

```bash
export QWEN_CODE_LANG=zh
```

This influences auto-detection on first startup (if you haven’t set a UI language and no `output-language.md` file exists yet).

## Custom Language Packs

For UI translations, you can create custom language packs in `~/.qwen/locales/`:

- Example: `~/.qwen/locales/es.js` for Spanish
- Example: `~/.qwen/locales/fr.js` for French

User directory takes precedence over built-in translations.

> [!tip]
>
> Contributions are welcome! If you’d like to improve built-in translations or add new languages.
> For a concrete example, see [PR #1238: feat(i18n): add Russian language support](https://github.com/QwenLM/qwen-code/pull/1238).

### Maintaining `zh-TW` (Traditional Chinese for Taiwan)

`zh-TW` is **not** an automatic OpenCC s2t conversion of `zh.js` — it is a hand-maintained Taiwan-vocabulary translation. When adding or updating keys, please follow the conventions below.

"CI enforced?" 열은 규칙을 어기면 `npm run check-i18n`이 빌드를 실패시키는지 나타냅니다. **No**인 행은 검토에서만 적용하는 표기 지침입니다. 해당 표현이 UI 외의 맥락에서는 올바를 수 있기 때문입니다. 예를 들어 문서 표기(U+6587 U+4EF6)는 "document"라는 뜻으로 사용할 수 있고, 열기 표기(U+6253 U+958B)는 대만의 구어에서 자연스럽습니다.

| Avoid                 | Use instead           | CI enforced? | Reason                                                                                                                                                                           |
| --------------------- | --------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 파일의 본토식 표기(U+6587 U+4EF6) | 파일의 대만식 표기(U+6A94 U+6848) | No | 파일시스템의 파일에는 대만식 용어를 사용합니다. 본토식 표기도 "문서"라는 뜻으로는 올바릅니다. |
| 서버의 본토식 번체(U+670D U+52D9 U+5668) / 간체(U+670D U+52A1 U+5668) | 서버의 대만식 표기(U+4F3A U+670D U+5668) | Yes | "server"에는 대만식 용어를 사용합니다. |
| 메뉴의 본토식 번체(U+83DC U+55AE) / 간체(U+83DC U+5355) | 메뉴의 대만식 표기(U+9078 U+55AE) | Yes | "menu"에는 대만식 용어를 사용합니다. |
| 링크의 본토식 번체(U+93C8 U+63A5) / 간체(U+94FE U+63A5) | 링크의 대만식 표기(U+9023 U+7D50) | Yes | "link"에는 대만식 용어를 사용합니다. 사슬을 뜻하는 글자 하나(U+93C8)는 블록체인(U+5340 U+584A U+93C8)처럼 쓰일 때 허용됩니다. |
| 열기의 구어 표기(U+6253 U+958B) | 열기의 대만 UI 표기(U+958B U+555F) | No | UI의 "open"에는 대만 선호 표기를 사용합니다. 구어 표기는 일상 대화에서 흔히 쓰입니다. |
| 변형 번체: 위하다(U+7232) / 열다(U+5553) / 역사(U+66C6 U+53F2) / 링크(U+93C8 U+63A5) | 대만 표준: 위하다(U+70BA) / 열다(U+555F) / 역사(U+6B77 U+53F2) / 링크(U+9023 U+7D50) | Yes | 원시 OpenCC s2t가 만드는 변형 번체입니다. 달력의 력(U+66C6)은 달력(U+65E5 U+66C6), 음력(U+8FB2 U+66C6), 서력(U+897F U+66C6)처럼 날짜를 나타낼 때 올바릅니다. CI는 잘못된 역사 두 글자(U+66C6 U+53F2)만 검사하며, 달력의 력 한 글자 자체는 금지하지 않습니다. |

번체 중국어 화자가 아닌 사람이 초기 번역값을 만들 때는 **원시 OpenCC `s2t` 출력을 그대로 붙여넣지 마십시오**. 기본 s2t 프로필은 대만에서 쓰지 않는 변형 번체(예: 위하다 U+7232, 열다 U+5553)를 만들고, 본토식 서버(U+670D U+52D9 U+5668)나 메뉴(U+83DC U+55AE) 등의 어휘도 대만식으로 바꾸지 않습니다. 구문 매핑이 있는 간체→대만 번체 변환 프로필 `s2twp.json`으로 시작한 뒤 대만 중국어 화자에게 검토를 요청하십시오.

The `check-i18n` script (run in CI via `npm run check-i18n`) will fail the build if any of the CI-enforced substrings above end up in a `zh-TW` value. See `scripts/check-i18n.ts → ZH_TW_FORBIDDEN_PATTERNS` for the full list. If a translation legitimately needs to contain a CI-forbidden substring, add its key to `ZH_TW_ALLOWED_EXCEPTIONS` in the same file with a brief justification.

> [!note]
>
> 이 검사는 중국어 단어 경계를 이해하지 못하는 단순 부분 문자열 매칭을 사용합니다. 따라서 두 글자 패턴이 복합어 경계를 가로질러 오탐지될 수 있습니다. 예를 들어 블록체인 인터페이스(U+5340 U+584A U+93C8 U+63A5 U+53E3)는 올바른 두 단어인 블록체인(U+5340 U+584A U+93C8)과 인터페이스(U+63A5 U+53E3)의 결합이지만, 경계에 금지된 본토식 링크 부분 문자열(U+93C8 U+63A5)이 생깁니다. 이런 예기치 않은 CI 실패가 발생하면 패턴을 삭제하지 말고 해당 번역 키를 `ZH_TW_ALLOWED_EXCEPTIONS`에 추가하십시오.

### Language Pack Format

```javascript
// ~/.qwen/locales/es.js
export default {
  Hello: 'Hola',
  Settings: 'Configuracion',
  // ... more translations
};
```

## Related Commands

- `/language` - Show current language settings
- `/language ui [lang]` - Set UI language
- `/language output <language>` - Set LLM output language
- `/settings` - Open settings dialog
