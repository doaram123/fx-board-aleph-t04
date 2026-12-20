# 오늘의 진짜 정보판 — USD/KRW 환율 모니터 (ALEPH T04)

- **추적 대상:** USD/KRW 환율 (`Frankfurter API`, `https://api.frankfurter.dev/v2/rate/usd/krw`)
- **기준 시간대:** `Asia/Seoul` (KST)
- **저장소 구조:** 실제 일별 기록(`Supabase live_daily_readings`)과 합성 fixture 테스트 상태를 완전히 분리

## 공개 합성 fixture 출처
`fixtures/aleph-04/` 폴더의 파일은 **ALEPH T04 공개 합성 fixture, 원본 그대로**입니다. (수정 없음)