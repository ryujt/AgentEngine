# SmartMD 렌더러

`vendor/`는 사용자가 지정한 같은 소유자의 `tools.camp/src/lib`에서 가져온 웹 렌더러 원본 모듈 9개의 변경 없는 스냅샷과, `smartmd-chat` 앱에서 작성한 10번째 모듈 `form-spec.js`(origin `smartmd-chat`)로 이루어진다. 웹 패키지 버전, Git revision, 원본 작업 트리 변경 여부와 파일별 SHA-256은 `source-manifest.json`에 기록한다. 파일 해시가 스냅샷의 정확한 식별자다. 이전 CLI mdview 스냅샷은 웹 원본으로 교체했다. 원본 트리에서 별도 라이선스 파일을 확인하지 못했으므로 이 저장소는 해당 코드에 새 라이선스를 부여하지 않는다.

`index.js`는 원본 전처리, 블록 파서, CJK 강조 보정과 코드/다이어그램 변환기를 사용한다. 다음 부분은 이 앱의 어댑터에서 추가한다.

- npm 의존성으로 marked·Mermaid를 제공하며 CDN 연결에 의존하지 않는다.
- 웹 원본의 ES module import와 marked 12 API를 사용한다. 지원 형식은 GFM, scalar frontmatter, 6개 callout, figure와 caption, 표 열/정렬 속성, 변수 표시, 중첩 예시용 text 펜스와 `mermaid`, `state`, `navigation`, `jobflow`, `layout` 다이어그램이다. 원본의 `diagram-conversion`은 별도 시각 편집기의 AI 변환 기능이며 Markdown 렌더링 태그가 아니다. `chart` 전용 펜스는 원본에 없다.
- 사용자 HTML은 문자로 표시한다. 속성 없는 `<br>`은 본문과 표 안에서 줄바꿈을 표시한다. 그 밖의 예외는 한 줄에 단독으로 놓인 안전한 빈 `<a id="n01"></a>` 절 앵커뿐이며, 생성된 HTML/SVG와 같은 DOMPurify 경로로 검사한다. 추가 속성·본문이 있는 앵커와 DOM 이름 충돌 ID는 허용하지 않는다. 스크립트, iframe, 폼, foreignObject는 허용하지 않는다. GFM 체크리스트의 완료/미완료 상태는 비활성 텍스트와 접근성 속성으로 보존하며 실제 input 요소는 DOM에 넣지 않는다.
- Mermaid는 strict 모드로 렌더링한다. 잘못된 다이어그램은 원문을 표시해 수정할 수 있다.
- Mermaid CSS를 호스트 문서에 넣지 않고 비활성 스타일시트에서 파싱해 해당 SVG 내부에 허용한 색상·선·글꼴 속성만 복사한다. 외부 URL과 import는 차단하고 HTML 라벨 대신 SVG 텍스트를 사용한다.
- Native Navigation·State의 escape된 문장부호는 검사된 SVG의 Text.data에서 한 번만 복원한다. 줄바꿈으로 tspan에 나뉜 엔티티도 처리하며, HTML로 다시 해석하거나 일반 Mermaid 라벨을 변경하지 않는다.
- 원본 다이어그램 `data-lang`·`data-source` 메타데이터와 문서 내부 이동용 제목 앵커는 어댑터가 추가한다. 제목 중복은 접미사로 구분하고 외부 링크에만 새 창과 `noopener noreferrer`를 적용한다.
- SmartMD 변환 후 원문 위치가 달라지는 경우 주변 원문을 찾아 보정하고, 확실하지 않은 위치는 `approx: true`로 표시한다. 선택 문자열과 주변 문맥도 함께 전달한다.
- 비동기 다이어그램 결과가 다른 세션이나 새 문서를 덮어쓰지 않도록 렌더링 버전을 확인한다.

```js
await renderSmartMarkdown(markdown, element);
const mark = locateAnchor(doubleClickEvent, element, markdown);
// {selectedText, context, lineStart, lineEnd, approx, blockIndex, x, y,
//  sourceStart?, sourceEnd?}
```

`x`, `y`는 렌더링 element의 전체 본문 좌상단을 기준으로 한 CSS 픽셀 값이다. 화면 좌표나 0–1 비율이 아니다. 문서 개정 이후에는 이전 마크를 제거해야 한다.

`sourceStart`와 `sourceEnd`는 줄바꿈을 LF로 정규화한 원문의 JavaScript UTF-16 인덱스이며 끝 위치는 포함하지 않는다. 정확히 매핑한 경우에만 두 필드를 반환하고, 그 범위의 원문은 `selectedText`와 같다. 한 문단·한 줄에 같은 단어가 반복돼도 DOM Selection의 위치로 구별한다. 확실히 구별할 수 없으면 블록 범위와 `approx: true`를 반환하며 정확한 문자 오프셋을 생략한다.

`source-manifest.json`의 SHA-256으로 `vendor/`가 스냅샷 그대로인지 확인할 수 있다. 이 저장소에는 원본 동기화 스크립트가 없다. 원본을 갱신하면 해시 목록도 함께 바꾸고 콘솔 렌더링 테스트를 다시 실행한다.

## 10번째 모듈: form-spec.js (P7/S3)

| 항목 | 값 |
|---|---|
| 파일 | `vendor/form-spec.js` (`yaml@2.8.4`만 import, 서버와 브라우저 공용) |
| manifest | `{name:"form-spec.js", sha256, origin:"smartmd-chat", sourceDirty:true}` |
| 원천 | 이 앱. tools.camp에는 아직 없다(`yaml` 의존성 없음, 정적 미리보기 형식 미정). tools.camp 반영과 `{{form.*}}` 결과 비교는 보류 |

폼 파이프라인(`form-mask.js`, `index.js`):

1. `prepareForms`: 원문에서 최상위 ```` ```form ```` 펜스를 찾아(`findFormFences`) YAML을 검증(`parseFormSpec`)하고, 본문을 자리표시자(`@form:<i>`)로 가린다. 목록·인용 안의 펜스와 위조 자리표시자는 폼 슬롯이 되지 않는다.
2. `escapeRawHtml`: 사용자 HTML을 문자로 만든다(빈 id 앵커 예외는 위와 같다).
3. 바인딩: 폼 펜스와 다른 코드 펜스 밖의 `{{form.<폼id>.<필드id>}}`를 제출값으로 바꾼다(`resolveFormBindings`). 값이 없으면 `(미제출)`, 줄바꿈은 공백으로 바꿔 줄 수를 유지한다. 값은 한 번만 이스케이프된다.
4. 렌더: 최상위 `code_fence` 블록의 자리표시자만 호출한 앱의 폼 UI가 차지한다(콘솔은 폼 UI를 제공하지 않는다). 서버의 폼 상태(`widgets.forms`)가 값·상태(draft/submitted/actioned…)를 정한다.

지원 필드: `text`, `textarea`, `number`, `date`, `daterange`, `select`, `multiselect`, `radio`, `checkbox`(`file`은 2차). 한 문서 최대 5개 폼, 폼당 30필드, 펜스 16KB. `authoring.md`에는 에이전트에 제공할 실제 지원 문법이 있다.
