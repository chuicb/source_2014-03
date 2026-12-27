#ifndef _KTDX_H_
#define _KTDX_H_

#ifndef LINE1
#define LINE1(x_) #x_
#endif // #ifndef LINE1
#ifndef LINE
#define LINE(x_) LINE1(x_)
#endif // #ifndef LINE

#ifndef TODO
#define TODO(msg_) message ( __FILE__ "(" LINE(__LINE__)  "): [TODO] " msg_ )
#endif // #ifndef TODO
#ifndef NOTE
#define NOTE(msg_) message ( __FILE__ "(" LINE(__LINE__)  "): [NOTE] " msg_ )
#endif // #ifndef NOTE

//////////////////////////////////////////////////////////////////////////
// [X2-FPS-CONFIG] Single source of truth for the target frame rate.
//
// The engine uses a FIXED timestep: CKTDXApp::SetFrameRate(n) sets
// m_fConstElapsedTime = 1/n, so "simulation steps per second" == "frames
// rendered per second" == n.  Raising n therefore raises BOTH the render rate
// and the simulation granularity.
//
// Because of this, every "frame count" constant below is really a *duration*
// that was written by hand for 70 fps.  If only SetFrameRate() is changed,
// the packet sync rate and the jitter buffer length drift linearly with n.
// To keep the original timing, every frame-count constant is derived from
// X2_TARGET_FPS here.  Do NOT hard-code frame counts anywhere else.
//
// This header is visible to every translation unit of KTDXLIB / X2Lib / X2
// through:  X2Lib/stdafx.h -> X2Main.h -> KTDX.h
//
// Baseline design (70 fps):
//   sync packet        every 7 frames  = 70/7 = 10.0 Hz, jitter buffer 100 ms
//   NPC robust resend  3*70  frames    = 210 frames  = 3.0 s
//   stale packet gap   70*10 frames    = 700 frames  = 10.0 s
//   non-host state     16 frames       = 228.6 ms
//
// NOTE on the achieved rate:
//   OnFrameMove() throttles with  Sleep( (DWORD)( fWaitTime * 1000.0f ) ),
//   i.e. it truncates to whole milliseconds with a 1 ms timer
//   (timeBeginPeriod(1), see DXUT.cpp:559 / KSystemTimer.h:36).
//   The truncation deliberately biases the loop toward "slightly too fast",
//   which keeps it out of the catch-up branch (that branch runs several
//   FrameProcess() calls inside one rendered frame and shows up as hitching).
//   Consequently the measured rate lands NEAR X2_TARGET_FPS, not exactly on
//   it; the error grows as the frame budget shrinks.  At 70 fps it is under
//   1%, at 144 fps it is on the order of a few percent.  Check the in-game
//   FPS readout (CKTDXApp::GetFrameMoveFPS) and lower X2_TARGET_FPS if the
//   measured value sits consistently above the refresh rate you are aiming at.
//   This is also why very high targets stop paying off: at 300+ fps the 1 ms
//   quantisation is a large fraction of the whole frame budget and the real
//   cost is CPU burn for no additional smoothness.
//////////////////////////////////////////////////////////////////////////

#define X2_TARGET_FPS                               144

// Network sync frequency in Hz.  Kept at the original 10 Hz so that both the
// send rate and the jitter-buffer length stay identical to the 70 fps build.
#define X2_NET_SYNC_HZ                              10

// Send interval AND receive jitter-buffer depth share this single value,
// exactly as the original code did.  Rounded so 70 fps still yields 7.
#define X2_FRAME_BUFFER_NUM                         ( ( X2_TARGET_FPS + ( X2_NET_SYNC_HZ / 2 ) ) / X2_NET_SYNC_HZ )

// NPC robust resend interval, derived from 3 seconds.
#define X2_NPC_ROBUST_PACKET_SEND_SECONDS           3
#define X2_NPC_ROBUST_PACKET_SEND_FRAMES            ( X2_NPC_ROBUST_PACKET_SEND_SECONDS * X2_TARGET_FPS )

// Stale NPC packet guard, derived from 10 seconds.
#define X2_NPC_RECEIVE_FRAME_MAX_GAB_SECONDS        10
#define X2_NPC_RECEIVE_FRAME_MAX_GAB_FRAMES         ( X2_NPC_RECEIVE_FRAME_MAX_GAB_SECONDS * X2_TARGET_FPS )

// Non-host NPC reaction simulation history depth, derived from 16 frames @70fps.
#define X2_NONHOST_SIM_STATE_HISTORY_FRAMES         ( ( 16 * X2_TARGET_FPS + 69 ) / 70 )

// P2P "no packet received" timeout, derived from 1000 frames @70fps (~14.3 s).
#define X2_P2P_NO_PACKET_TIMEOUT_FRAMES             ( ( X2_TARGET_FPS * 1000 ) / 70 )

// Default screen mode used when the option file has no saved FULLSCREEN key.
// Exclusive fullscreen bypasses the desktop compositor (DWM), which is the
// single largest latency factor on Windows Vista and later.  1 = fullscreen.
#define X2_DEFAULT_FULLSCREEN                       1

// Frame-rate cap for the heaviest states (village / square / wedding).
// Those three were originally throttled to 40 fps, most likely as a guard for
// crowded towns.  Separate knob so they can be lowered again without touching
// the gameplay states.
#define X2_HEAVY_STATE_FPS                          X2_TARGET_FPS

// Back buffer count.  DXUT matches the zero-initialised value up to 1, i.e.
// plain double buffering.  2 lets the CPU run one frame ahead of the GPU.
// Set to 1 to restore the original behaviour.
#define X2_BACK_BUFFER_COUNT                        2

// The sync packet stores the pack count in a BYTE field (byNumPacks).
// At 10 Hz this limit is reached at 2550 fps; guard anyway.
#if ( X2_FRAME_BUFFER_NUM > 255 )
#error "[X2-FPS-CONFIG] X2_FRAME_BUFFER_NUM does not fit into the BYTE field byNumPacks."
#endif

//////////////////////////////////////////////////////////////////////////
// [X2-COMBO-FEEL] Tuning knobs for the combo / command-chaining input path.
//
// These are *time* values in seconds, not frame counts, so they do not need
// to be re-derived if X2_TARGET_FPS changes again.  Every one of them has an
// exact "original behaviour" value documented next to it.
//
// Background, for the reader who has not traced this code before:
//
//   A combo state declares an input window in its lua state table
//   (EVENT_PROCESS_TIME = { keyInputStart, keyInputEnd, stateChange }).
//   The ELSE_IF_STATE_CHANGE_ON_EX_ family of macros in X2Lib/X2GUUser.h
//   evaluates it once per simulation frame:
//
//       if( pressedZ within [keyInputStart, keyInputEnd) ) flag = true;
//       if( flag && animTime > stateChange ) -> change state
//
//   so a press is *accepted* inside the window and the actual state change
//   is deferred to 'stateChange'.  Three things go wrong for the player:
//
//   (1) A press one frame before the window opened is thrown away, because of
//       the hard lower bound.  That is the classic "the combo did not come
//       out" feeling, and it gets more likely the narrower the window is.
//   (2) A press during hit-stop (fStopTime / fStop2Time) is thrown away as
//       well: while the frame is frozen the state machine does not run at
//       all, so the single-frame 'oneZ' edge simply expires unseen.
//   (3) A press while m_fCanNotAttackTime is running is deleted by the filter
//       in SetInputData(), and a press from the last frames of a state belongs
//       to a state that is already past its window.
//
//   The knobs below address those without touching a single existing lua
//   timing value, so nothing about which combo is possible at which animation
//   time changes - only the tolerance around it.
//////////////////////////////////////////////////////////////////////////

// (1) Input window tolerance, applied inside the
//     ELSE_IF_STATE_CHANGE_ON_EX_ / IF_STATE_CHANGE_ON_EX_ /
//     *_STRUCT / ELSE_IF_SET_EVENT_FLAG macros.
//
//     PRE  : how far *before* keyInputStart a press still counts.
//     POST : how far *after*  keyInputEnd   a press still counts.
//
//     Note that POST cannot move the state change itself: the change still
//     happens at 'stateChange', which is normally later than keyInputEnd.
//     It only stops the press from being dropped while the state is already
//     in its recovery part.
//
//     Set both to 0.0f to get back the exact original evaluation.
#define X2_COMBO_INPUT_PRE_BUFFER                   0.05f
#define X2_COMBO_INPUT_POST_BUFFER                  0.05f

// (2) Attack-button press memory (see CX2GUUser::SetInputData).
//
//     'oneZ' / 'oneX' are one-frame edges, and (2) + (3) above delete exactly
//     those single frames - in both cases the player did press the button he
//     meant to press.  m_fCanNotAttackTime is armed by the state script (144
//     places, 0.1 .. 0.5 s); the most common one is the end of an attack:
//
//         if( m_pXSkinAnimFuture->IsAnimationEnd() == true )
//         {
//             StateChange( USI_WAIT );
//             m_fCanNotAttackTime = 0.1f;
//         }
//
//     so pressing Z as the previous attack ends - the normal way to keep a
//     combo going - was silently dropped.
//
//     The press is now remembered for this long and re-presented to the state
//     machine.  The timer does not run down while the unit is frozen or while
//     m_fCanNotAttackTime is active - in both cases the state machine is not
//     allowed to react, so letting the memory expire there would be pointless.
//     The memory is cleared by every state change, so one press can never
//     start two attacks, and in practice it is bounded by "until the current
//     state ends".  The single exception is the jump / dash carry described in
//     (2c) below, which is bounded by X2_COMBO_INPUT_CARRY.
//
//     Covered edges: oneZ, oneX, oneDoubleZ, oneDoubleX, oneUp, oneDown.  The double-tap
//     variants are included because the Sheath Knight and Ara "XXX loop"
//     finishers are guarded by oneDoubleX.  oneUp is the aerial movement key -
//     double jump, wall jump, levitation - and it is an edge input just like
//     Z/X (the *level* flags are pureUp / pureDoubleUp), so the same one-frame
//     loss applies to it.  The direction keys, the skill keys and
//     pure/pureDouble are level inputs and need no memory.
//
//     The memory is applied to the InputData *structure*; the caller's own
//     buffer (CX2Game::m_InputData) is handed back unchanged, because the game
//     itself reads it later in the same frame as a plain one-shot edge.
//
//     Because one press may now be presented on more than one frame, anything
//     that COUNTS a press (or that must run once per press) has to ask for the
//     first frame of the burst instead of the raw flag:
//
//         CX2GUUser::IsAttackEdgeZ() / IsAttackEdgeX()
//         CX2GUUser::IsAttackEdgeDoubleZ() / IsAttackEdgeDoubleX()
//
//     These degrade to the raw flag when X2_COMBO_INPUT_MEMORY is 0.0f.  The
//     full list of converted sites is in X2Lib/X2GUUser.h next to the helpers
//     (Raven's and Eve's m_iSuccessiveHit_OneZ, Raven's
//     m_iRWTMaxComboLoopCount, EL's m_iComboXXdownXMaxLoopCount, the training
//     room key sequence display and the riding pet skill picker).  Everything
//     else either latches a boolean flag (idempotent) or calls StateChange,
//     which clears - or, for jump / dash, carries - the memory.
//
//     0.0f disables the memory and restores the original behaviour exactly.
#define X2_COMBO_INPUT_MEMORY                       0.08f

// (2b) Hard-stall guard for the memory above.
//
//      The timer only advances while SetInputData() is being called, and the
//      game skips that call entirely in a few situations: CX2Game::KeyProcess()
//      returns early while the cash shop is open (and before it does anything at
//      all when the player unit is missing), and a level load or alt-tab simply
//      stops the frame loop.  Without a guard the press would sit in memory for
//      minutes and the attack would fire the instant the game resumed, which
//      reads as a "ghost attack" that nobody asked for.
//
//      If more than this many seconds pass between two input samples the whole
//      memory is dropped.  Measured on m_fTime, the application clock.
#define X2_COMBO_INPUT_STALL_RESET                  0.5f

// (2c) Carry a press across a transition into a movement state.
//
//      Clearing the memory on every state change is what guarantees "one press,
//      one attack", but it also throws away the one press that an advanced
//      player makes on purpose: the attack key is pressed one to four frames
//      BEFORE the jump or the dash comes out, so that it is already down when
//      the aerial / dash attack window opens.  That is what ">>^Z" and the dash
//      attack are, and without the carry the press dies in the transition frame
//      and the move does not come out - the old, slower "press it again" feel.
//
//      A press that no state consumed now survives the transition for at most
//      this long, and only when the new state is one of the jump / dash states
//      (USER_STATE_ID USI_JUMP_READY .. USI_DASH_JUMP_LANDING, a contiguous
//      block - see CX2GUUser::IsInputCarryState).  USI_WAIT, USI_WALK and every
//      attack state are deliberately excluded: an attack that has just ended
//      must never be followed by a queued one, and a press that DID start an
//      attack is cleared by that transition exactly as before, because that
//      transition is what consumed it.
//
//      Only Z and X are carried.  The double-tap flags are always cleared -
//      carrying them could re-trigger a dash out of the new state.
//
//      0.0f disables the carry and restores the old behaviour exactly.
#define X2_COMBO_INPUT_CARRY                        0.05f

// (2d) Walk / back-walk cancel from a direction FLICK.
//
//      WALK_CANCEL_AFTER and BWALK_CANCEL_AFTER test pureRight / pureLeft, i.e.
//      "the direction is held on this frame".  That is fine for a player who
//      holds the stick through the attack, but a flick - tap the direction and
//      let go, which is how a step / walk cancel is normally done in a hurry -
//      is gone by the time the cancel time opens, and the cancel is eaten.
//
//      A direction tap is now remembered for this long and accepted by those two
//      macros as well (see CX2GUUser::IsRecentTapRight / IsRecentTapLeft).  Only
//      the two cancel macros use it: the direction *state* (pureRight/pureLeft,
//      walking, dashing) is not touched anywhere.
//
//      0.0f disables it, and the macros then evaluate exactly as before.
#define X2_COMBO_WALK_TAP                          0.06f

// (2e) Down flick, for the down-variants of the attack chains.
//
//      The down variant of a chain (X4DOWN, the dash combo X3 down, Eve's
//      ZZZdownZ / XXdownX, EL's XX down X) is selected by "down is held while
//      the attack key is pressed".  Pressing down first and then the attack key
//      is covered by the press memory above; the other order - flick down and
//      then hit the attack key - is not, because by then pureDown is already
//      false again.  That is exactly the order a player uses when chaining the
//      move repeatedly down a staircase or a slope ("plowing"), and when the
//      flick misses, the plain variant comes out instead of the down one.
//
//      The flick is remembered for this long and accepted by those chord tests
//      (CX2GUUser::IsRecentTapDown).  Nothing else reads it: pureDown itself,
//      the physics that uses it, and every other input are untouched.
//
//      0.0f disables it and every chord test then evaluates as before.
#define X2_COMBO_DOWN_TAP                          0.06f

// (2f) Let the press memory survive the "no jump" lock.
//
//      m_fCanNotJumpTime (0.2 s, armed by the end of an aerial attack in every
//      character) zeroes oneUp exactly the way m_fCanNotAttackTime zeroes
//      oneZ/oneX - but only the attack one pauses the memory, so a jump pressed
//      inside that 0.2 s window is dropped after X2_COMBO_INPUT_MEMORY (0.08 s)
//      and the player has to press again.
//
//      With this on, the memory does not run down while the jump lock is up, so
//      the jump comes out on the first frame the lock allows it - the same rule
//      that already applies to attacking.
//
//      0.0f restores the old behaviour.  This is a gameplay-level change: it
//      makes "jump again as soon as the aerial attack is over" much easier, so
//      turn it off if that is not wanted.
#define X2_COMBO_INPUT_HOLD_JUMP                    1.0f

// (2g) A flick of Z/X counts at the skip point.
//
//      The "skip point" macros (ELSE_IF_KEY_PRESSED_AT_SKIP_POINT_*) are how
//      every attack, skill and landing animation is cut short into USI_WAIT:
//      hold any listed key and, once the animation passes fSkipTime, the state
//      ends.  They test pure* - "the key is down on this frame" - so a tap that
//      is already over by fSkipTime is silently eaten and the whole recovery
//      plays out.  Experienced players work around it by holding the next key
//      early; that workaround is what this knob hands to everyone.
//
//      A tap of Z or X is remembered for this long (CX2GUUser::IsRecentTapZX)
//      and accepted by the four macros that test pureZ/pureX:
//
//          ELSE_IF_ARROW_ZXASDC_PRESSED_AFTER        41 call sites
//          ELSE_IF_ZX_PRESSED_AFTER                   7 call sites
//          ELSE_IF_KEY_PRESSED_AT_SKIP_POINT_ZXC     96 call sites
//          ELSE_IF_KEY_PRESSED_AT_SKIP_POINT_ZXCAS   24 call sites
//
//      Strictly weaker than the hold it replaces: the key is only remembered for
//      0.06 s, so nothing a held key would not already have done can happen, and
//      every call site still gates its state change on its own time value (the
//      smallest one found is 0.200 s; the two Lua defaults that are reachable
//      are 9999.f).  The timer is also cleared on every state change, so the
//      press that started the current animation cannot skip it.
//
//      0.0f disables it, and all four macros then evaluate exactly as before.
#define X2_COMBO_SKIP_TAP                          0.06f

// (2h) A skill pressed a few frames early still cancels.
//
//      The skill-cancel macros (SKILL_CANCEL_AFTER and friends) are
//      "now > time && SpecialAttackEventProcess()", and SpecialAttackEventProcess
//      only looks at the skill key's *edge* on the current frame.  Held keys do
//      not help - oneA..oneR are one frame wide - so a skill key pressed a
//      couple of frames before the cancel time is simply lost, and the player
//      has to press again.  Ordinary (ASUT_ANYTIME) skills are not affected by
//      that timing because the walk/jump path offers them every frame; it is the
//      ground/air-conditioned skills, which are only offered at the cancel
//      points, that have to be pressed on the exact frame.
//
//      The press is remembered for this long and offered again, but *only* while
//      a skill-cancel site is asking (CX2GUUser::SpecialAttackEventProcessAtCancelSite
//      sets the flag for the duration of its own call), never from the ordinary
//      skill-use path.  The remembered press is spent the moment a skill is
//      actually used and is cleared on every state change, so one press can
//      never activate two skills and it cannot fire in a state the player has
//      already left.
//
//      0.0f disables it and both the remembering and the offer disappear.
#define X2_COMBO_SKILL_PRE                          0.06f

// (3) Double-tap (dash) detection gap.  Single source of truth for the value
//     that used to be copy-pasted as DOUBLE_INPUT_GAP into KTDIDevice.cpp,
//     KTDIDeviceWinKey.cpp and KTDIManager.cpp.
//
//     The value is unchanged; only *when* it starts counting changed.  It used
//     to count down from the first PRESS, so a first tap that was held a bit
//     too long (or auto-repeated) had already eaten most of the budget by the
//     time the player released and tapped again - the dash simply did not come
//     out.  It now counts down from the RELEASE of the first tap (the DoubleKey
//     state machine already tracks that in bKeyUp), so the player always gets
//     the same gap for the second tap no matter how long the first one lasted.
//
//     Consequence to be aware of: a long press followed by a quick re-press
//     also registers as a double tap now.  That is intentional - the window is
//     a property of the two presses, not of the hold time - but it is the one
//     visible behaviour change, and it is why the value itself was not raised.
#define X2_DOUBLE_INPUT_GAP                         0.4f

// [X2-COMBO-FEEL] Constraints on the values above, for whoever edits them:
//     X2_COMBO_INPUT_PRE_BUFFER  >= 0.0f
//     X2_COMBO_INPUT_POST_BUFFER >= 0.0f
//     X2_COMBO_INPUT_MEMORY      >= 0.0f
//     X2_COMBO_INPUT_STALL_RESET >  0.0f
//     X2_COMBO_INPUT_CARRY       >= 0.0f
//     X2_COMBO_WALK_TAP          >= 0.0f
//     X2_COMBO_DOWN_TAP          >= 0.0f
//     X2_COMBO_SKIP_TAP          >= 0.0f
//     X2_COMBO_SKILL_PRE         >= 0.0f
//     X2_COMBO_INPUT_HOLD_JUMP   >= 0.0f  (any value > 0 enables it)
// A negative tolerance simply widens nothing and a zero memory silently
// disables the feature, so nothing crashes - it just quietly does nothing.
//
// There is deliberately NO #if guard here: the preprocessor only evaluates
// integer constant expressions, and all of these are float literals, so
//   #if ( X2_COMBO_INPUT_MEMORY < 0.0f )
// is MSVC C1017 "invalid integer constant expression" and breaks the build of
// every project that includes this header.  That is exactly how the KTDXLib /
// X2Lib / X2 build broke once - do not add it back.



//////////////////////////////////////////////////////////////////////////
// 2009-06-01, dmlee, 
// 항상 포함되어야 하는 macro는 _ALWAYS_ 안쪽에 정의해서 사용
// 본섭 패치 버전은 _SERVICE_
// 오픈테섭 패치 버전은 _SERVICE_, _OPEN_TEST_
// 해외 패치 버전은 _FOREIGN_
// 테스트 코드를 포함한 사내 패치 버전은 _IN_HOUSE_
// 테스크 코드를 제외한 사내 패치 버전은 _IN_HOUSE_SERVICE_READY_QA_
//////////////////////////////////////////////////////////////////////////





//#define NVPerfHUD
//#define PROFILE_BUILD // Uncomment this line to enable profiling


#define _ALWAYS_
//#define _SERVICE_MANUAL_LOGIN_ // 본섭에 VC++에서 디버깅으로 접속할 때
//#define _SERVICE_
//#define _OPEN_TEST_
//#define _OPEN_TEST_2_
//#define _NEXON_KR_
//#define _GAMANIA_TW_
//#define _IN_HOUSE_
//#define _IN_HOUSE_SERVICE_READY_QA_

//#ifdef  TARGET_UNDEFINED
//    #define _NEXON_KR_
//    #define _IN_HOUSE_
//    #define _TEST_UNPACK_
//#endif  TARGET_UNDEFINED


#ifdef _USE_BOOST_CONST_STRING_

#define BOOST_CONST_CSTRING             boost::const_cstring
#define BOOST_CONST_STRING_CREF( x )    boost::cref( x )

#else

#define BOOST_CONST_CSTRING             std::string
#define BOOST_CONST_STRING_CREF( x )    ( x )

#endif

// 패키지 암호화는 무조건 !! - robobeg, 2014-01-21
#define _ENCRIPT_SCRIPT_

#if defined( _IN_HOUSE_SERVICE_READY_QA_ )
	#pragma NOTE( "ktdx.h 의 _IN_HOUSE_SERVICE_READY_QA_ 실행!" )
	#define NO_GAMEGUARD
	#define MASS_FILE_FIRST			// 실제 파일보다 kom파일에서 먼저 찾기
    //#define _ENCRIPT_SCRIPT_

	// 아이템 치트로 사는 인터페이스
	#define ITEM_CHEAT_POPUP_TEST
	// 마을에서 개발자는 캐릭터 빨리 달릴 수 있게
	#define VILLAGE_FLASH_MAN_DEV_ONLY
	// 운영자용 해당 카데고리 아이템 다 팔아버리기 기능. 테스트 용도로 급히 제작. 안정성 보장 못함!!
	#define AUTH_AUTO_SELL_ITEM	 

	// 데미지 로그
//	#define ADD_DAMAGE_LOG 	// 해외팀 제거
	
	// 사내 테스트용 편의 단축키 추가
//	#define ADD_SHORT_CUT_KEY_IN_HOUSE 	// 해외팀 제거

	// 다 팔기, 다 버리기
	#define AUTH_AUTO_SELL_ITEM
	#define JUNK_AVATAR
	// 운영자용 랜덤아이템 자동열기 기능
//	#define AUTH_RANDOM_ITEM_AUTO_OPEN 	// 해외팀 제거

	// cheat command 입력 shortcut key, '/' 키를 누르면 마지막으로 입력한 치트명령어가 실행됨
	#define CHEAT_COMMAND_SHORT_CUT_KEY_TEST

	//#define FIX_HIT_FLY_RIDING_PET_MOTION

	// 작업내용: 버프 지워주는 치트 기능 추가.
	#define ERASE_BUFF_CHEAT

	// 작업내용: 자유훈련장에서 숫자키로 몬스터 소환 하기
	#define SUMMON_MONSTER_BY_PRESS_KEY_AT_TRAINING_GAME

	//////////////////////////////////////////////////////////////////////////
	// 이름: 오현빈
	// 아이디: hboh88
	// 작업시작날짜: 2013-12-18
	// 작업내용: 사내서버에서 접속군 오류 발생했을 때 무조건 솔레스로 붙이도록 임시 작업.
	//		   : TODO: 장기적으로는 자기자리에 서버 뛰우더라도 서버군이 다르면 안 됨.
	//				   서버 작업 필요
	#define FORCE_SERVER_GROUP_ID_SETTING_WHEN_ERROR
	//////////////////////////////////////////////////////////////////////////

#elif defined( _SERVICE_ ) || defined( _OPEN_TEST_ )
	#pragma NOTE( "ktdx.h 의 _SERVICE_ 실행!" )
	#ifndef _SERVICE_MANUAL_LOGIN_
		//#define _ENCRIPT_SCRIPT_
	#endif _SERVICE_MANUAL_LOGIN_
		
//	#define NO_GAMEGUARD	// 해외팀 제거
    // #define CHECK_NP_HACKUSER	// 핵유저에 한해서 게임가드 실행
	//#define BUG_TRAP				// X2Main.cpp 로 이관
	#define MASS_FILE_FIRST			// 실제 파일보다 kom파일에서 먼저 찾기

// 허상형 : [2009/8/4] //	핵실드
//	#define	HACK_SHIELD		// 해외팀 제거
//{{ 허상형 : [2009/10/26] //	핵쉴드 LMP기능
//	#define	HS_LMP			// 해외팀 제거
//{{ 허상형 : [2010/5/24/] //	핵실드 어드민 계정 검사 안함
//	#define HS_NO_ADMIN_NEED	

//	#define ADD_CHKOPT_ABNORMAL_FUNCTION_CALL_V2	// 핵실드 기능 추가	// 해외팀 제거
//	#define ADDITIONAL_HS							// 핵실드 기능 추가	// 해외팀 제거
//	#define SEND_URL_TO_NEXON				// 어느 매체를 통해 게임 내 유입이 많이 이루어졌는지, 신규가입을 많이 했는지 넥슨쪽에 URL전달 // 해외팀 제거
//	#define SEND_NEXON_WISE_LOG_BY_URL		// 넥슨 유저 접속 및 케릭터 생성 관련 와이즈 로그 전송 // 해외팀 제거
	//#define AVATAR_IMAGE_TEST				// kimhc // 홈페이지 개편에서 아바타 이미지 표현으로 사용될 캐릭터 이미지 캡쳐 기능 테스트

#ifdef _OPEN_TEST_
	// 아이템 치트로 사는 인터페이스
//	#define ITEM_CHEAT_POPUP_TEST // 해외팀 제거
//	#define ADD_SHORT_CUT_KEY_IN_HOUSE		/// 사내 테스트용 편의 단축키 추가 // 해외팀 제거

//	#define INACTIVATION_MINIMIZE_ALL_WINDOW_AT_START	// mauntain	/ 김태환 / 2013-02-13 / X2.exe 실행시 윈도우 모든 화면 최소화 되는 기능 해제 ( 적용 보류 ) // 해외팀 제거

//	#define CHECK_INVALIDE_CASH_SHOP_ITEM // 오현빈 // 2013-10-04 // ItemTemplet에 없는 아이템을 빌링에 올렸을 때 미리 알려주기

#endif	// _OPEN_TEST_
	

#elif defined( _FOREIGN_ )
	#pragma NOTE( "ktdx.h 의 _FOREIGN_ 실행!" )
    #define OPTIMIZED_P2P
	//#define _ENCRIPT_SCRIPT_
    #define NO_GAMEGUARD
	

#elif defined( _IN_HOUSE_ )
    #pragma NOTE( "ktdx.h 의 _IN_HOUSE_ 실행!" )
	#define NO_GAMEGUARD
    //#define CHECK_NP_HACKUSER // 사내에서는 전사용자 대상으로 게임가드 실행
	//#define _USE_NEXON_MSG_INHOUSE // 사내에서 본섭 넥슨메신져 열결 (왠만해선 사용하지 말자.)
	
	//#define	HACK_SHIELD

    //#define MASS_FILE_FIRST

#ifdef HACK_SHIELD
//	#define	HS_LMP									// 해외팀 제거
//	#define ADD_CHKOPT_ABNORMAL_FUNCTION_CALL_V2	// 핵실드 기능 추가	// 해외팀 제거
//	#define ADDITIONAL_HS							// 핵실드 기능 추가	// 해외팀 제거
#endif

#else 
	#pragma NOTE( "ktdx.h 의 define 확인하기.!" )
	NOT GOOD.

#endif // _SERVICE_

//#if defined( NDEBUG )	// kimhc // 2010-06-28 // 사내 또는 오픈테섭 릴리즈에서만 적용
//#define	IGA_TEST	//kimhc // 2010-03-03 // 광고 노출도 적용
//#endif	// #if defined( NDEBUG )

// 더미다 적용
//#define IN_TESTING_THEMIDA_BY_TOOL_TEAM


// Always ----------------------------------------------------------------------
#ifdef _ALWAYS_
#	include "Always.h"
#	include "AlwaysButConditionally.h"
#endif _ALWAYS_
// -----------------------------------------------------------------------------





// New_Village -----------------------------------------------------------------
#ifdef NEW_VILLAGE

#ifndef _SERVICE_
#define KHELP_SYSTEM_TEST			
//#define CHECK_OPENED_DEVICE
//#define MEMORY_LEAK_DETECTION_TEST	
#define NEW_VILLAGE_AUTO_SD_UNIT
#endif


// 새 마을 렌더링 테스트
#define NEW_VILLAGE_RENDERING_TEST

//#define SQUARE_CAMERA_TRACKING_TEST		// 광장에서 카메라가 캐릭터 느리게 따라가게 테스트 



// 캐릭터 백그라운드 로딩 테스트
/** skinned mesh의 background 로딩 관련 작업을 테스트하기 시작하다.
- jintaeks on 2008-12-12, 11:12
광장에 진입할 때 X2WorldObjectSkinMesh.cpp 객체의 로딩 작업을 완료하다.
- jintaeks on 2008-12-13, 15:07*/
#define UNIT_BACKGROUND_LOADING_TEST // 항상 적용토록 하고 매크로 제거, robobeg, 2013-12-30

/** 광장에 진입하고 나서 광장으로 들어오는 다른 유저들의 리소스 로딩 작업을 검토하기 시작하다.
- jintaeks on 2008-12-13, 15:07*/
#define EQUIP_BACKGROUND_LOADING_TEST // 항상 적용토록 하고 매크로 제거, robobeg, 2013-12-30


// 새마을 버전에 광장 유닛 백그라운드 로딩 적용시키기
#define NEW_VILLAGE_UNIT_BACKGROUND_LOADING_TEST // 항상 적용토록 하고 매크로 제거, robobeg, 2013-12-30


// 새마을 버전에 fieldnpc 백그라운드 로딩
//#define NEW_VILLAGE_FIELD_NPC_BACKGROUND_LOADING_TEST


// uitextureData에서 SetTex호출 할때 텍스쳐가 바뀐 경우에만 settex호출하도록 수정
#define EFFICIENT_SET_TEX_FOR_UI


#define UNIT_NEW_MOTION // 모션 분리 (광장 이모션)

#define NPC_SOUND   // npc대사치기...
#define OTHER_ROAD	// 갈림길
#define UNIT_EMOTION
#define CHANGE_CHANNEL      // 채널이동	

#endif NEW_VILLAGE


// -----------------------------------------------------------------------------
// 기술지원팀 최적화 작업 : robobeg, 2013-11-08


#define X2OPTIMIZE_REMOVE_MASS_FILE_MANAGER_LOCK            // mass file manager 의 랙 제거, 항상 적용토록 하고 코드에서는 매크로 제거, robobeg 2013-12-30
//#define X2OPTIMIZE_MASS_FILE_MANAGER_PER_THREAD_SYNC_IO   // 기본으로 적용토록 함
#define X2OPTIMIZE_FIELD_NPC_BACKGROUND_LOAD
#define	X2OPTIMIZE_GAME_CHARACTER_BACKGROUND_LOAD
#define	X2OPTIMIZE_REFACTORING_RESOURCE_BACKGROUND_LOAD	// UnitLoader 와 호환성을 가지게 하기 위해
#define X2OPTIMIZE_GAME_PET_BACKGROUND_LOAD
#define	X2OPTIMIZE_DEVICE_HOLDER_VECTOR_TO_LIST
#define	X2OPTIMIZE_INFORM_FIRST_FRAME_OF_SIMULATION_LOOP
#define X2OPTIMIZE_SOUND_BACKGROUND_LOAD // 사운드 리소스 백그라운드 로딩 지원, 파일 IO 는 백그라운드에서, fmod 설정은 fmod 쓰레드에서
#define	X2OPTIMIZE_MASS_FILE_BUFFER_MANAGER // 기본으로 적용토록 하고 매크로에서 제거, robobeg, 2013-12-30
#define X2OPTIMIZE_SIMULATION_LAG_LIMIT
#define X2OPTIMIZE_ANIMATION_LOSSY_COMPRESSION
//#define X2OPTIMIZE_KFILESERIALIZER_MODIFIED   // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
//#define X2OPTIMIZE_NPC_LUASPACE_SHARING       // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08

//#define SERV_KTDX_OPTIMIZE_UDP_PACKET_PACK    // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
#define SERV_KTDX_OPTIMIZE_UDP_PACKET_CHECKSUM
#define X2OPTIMIZE_ROBUST_NPC_FINAL_STATE
#define X2OPTIMIZE_ROBUST_NPC_ROTATION
//#ifdef  SERV_KTDX_OPTIMIZE_UDP_PACKET_PACK
#define SERV_KTDX_OPTIMIZE_NEW_UDP_CONNECTION_STRATEGY
#define SERV_KTDX_OPTIMIZE_UDP_ROBUST_CONNECTION
//#endif  SERV_KTDX_OPTIMIZE_UDP_PACKET_PACK

//#define X2OPTIMIZE_PARTICLE_SEQUENCE_DVB 	    // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
//#define  X2OPTIMIZE_PREVENT_ERRANEOUS_GAMEUNIT_PUSH // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
#define X2OPTIMIZE_NPC_NONHOST_SIMULATION
//#ifdef  X2OPTIMIZE_NPC_NONHOST_SIMULATION
//#define X2OPTIMIZE_NPC_NONHOST_SIMULATION_ANALYSIS
//#endif  X2OPTIMIZE_NPC_NONHOST_SIMULATION
#ifdef  X2OPTIMIZE_NPC_NONHOST_SIMULATION
// 비방장 시뮬레이션 오버헤드를 최소화한다.
#define X2OPTIMIZE_NPC_NONHOST_SIMULATION_REDUCE_OVERHEAD
//#define X2OPTIMIZE_PUSH_PASS_BUG_FIX					// robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
//#define X2OPTIMIZE_USER_USER_PUSH_PASS_SYNC           // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
//#define X2OPTIMIZE_USER_USER_PUSH_PASS_SYNC_BUG_FIX   // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
// 통신 오류 등으로 인해 npc state 가 범위를 초과했을 때 크래쉬가 발생하는 것을 막는다
//#define X2OPTIMIZE_NPC_STATE_INDEXING_CRASH_BUG_FIX   // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
#endif  X2OPTIMIZE_NPC_NONHOST_SIMULATION
// 서로 다른 필드나 마을에 있는 파티원끼리 불필요하게 udp peer 연결하는 문제 방지
//#define X2OPTIMIZE_PARTY_UDP_CONNECTION_BUG_FIX       // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
// 비방장 유저가 NPC 투과 스킬 사용시 방장 컴퓨터에서 NPC 가 밀리는 버그 수정
//#define X2OPTIMIZE_USER_PASS_PUSH_UNIT_TIME_BUG_FIX   // robobeg : 항상 적용되게 하고 매크로는 주석처리함, 2013-11-08
#define X2OPTIMIZE_LINEMAP_LINEGROUP

// shader 상수 업데이트 최적화 : hcsung, 2013-11-08
#define X2OPTIMIZE_SETSHADERCONSTANT
// NPC 그림자 컬링 : hcsung, 2013-11-08
#define X2OPTIMIZE_NPC_SHADOW_CULLING
// 월드 오브젝트 mesh subset 부분 컬링 : hcsung, 2013-11-08
#define X2OPTIMIZE_CULLING_WORLDOBJECTMESH_SUBSET
// NPC headbone frame 찾는 부하 개선 : hcsung, 2013-11-08
#define X2OPTIMIZE_NPC_DOSCALEHEADBONE
// 월드 오브젝트 mesh subset, bounding sphere 가 view frustum 안에 완전히 들어오면 부분컬링 안 함 : robobeg, 2013-12-03
#define X2OPTIMIZE_CULLING_WORLDOBJECTMESH_SUBSET_SPEEDUP

// 게임 옵션 : 캐릭터,NPC 그림자 표시 : hcsung, 2013-11-08
#define X2OPTIMIZE_UNIT_SHADOW_SHOW_BY_GAMEOPTION
// 게임 옵션 : NPC 죽을때 나는 사운드 : hcsung, 2013-11-08
#define X2OPTIMIZE_NPC_DIELIGHT_SOUND_BY_GAMEOPTION
// 게임 옵션 : damage effect 표시 : hcsung, 2013-11-08
#define X2OPTIMIZE_USER_DAMAGEEFFECT_SHOW_BY_GAMEOPTION
// 게임 옵션 : 게임옵션 자동 설정 : hcsung, 2013-11-08
#define X2OPTIMIZE_AUTOSETUP_GAMEOPTION
// damage effect 충돌검사 최적화 : hcsung, 2013-11-08
#define X2OPTIMIZE_DAMAGEEFFECT_COLLISION
// 파티클 컬링 : hcsung, 2013-11-08
#define X2OPTIMIZE_CULLING_PARTICLE
// dynamic buffer 의 수를 늘여서 lock 오버헤드를 줄인다 : hcsung : 2013-11-20
#define X2OPTIMIZE_DYNAMICVB_DISCARD


// 파티클, 이펙트 handle 화 : robobeg, 2013-11-08
#define X2OPTIMIZE_PARTICLE_AND_ETC_HANDLE
// 파티클, 이펙트 시뮬레이션을 렌더링 직전에 1번 하기 : robobeg, 2013-11-08
#define X2OPTIMIZE_PARTICLE_AND_ETC_SIMULATION
// 컴파일 및 런타임에 각종 이펙트 handle 의 validity 를 체크할 수 있도록 함 : robobeg : 2013-11-14
#define X2OPTIMIZE_HANDLE_VALIDITY_CHECK
// 마을 PET 리소스 백그라운드 로드 : robobeg : 2013-11-08
#define X2OPTIMIZE_VILLAGE_OR_SQUARE_PET_BACKGROUND_LOAD
// 효율적인 stl container 로 대체 : robobeg, 2013-11-08
#define X2OPTIMIZE_STL_CONTAINER_USAGE
// 불필요한 pointer 사용 자제 : robobeg, 2013-11-08
#define X2OPTIMIZE_REMOVE_UNNECESSARY_PTR
// shared ptr -> intrusive ptr 로 대체 : robobeg, 2013-11-08
#define X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR
// NPC heuristic update 에 의한 최적화 : robobeg, 2013-11-08
#define X2OPTIMIZE_NPC_ADAPTIVE_FRAME_MOVE
// 호환성 유지를 위해 기존 NPC 스크립트 포맷도 지원
#define X2OPTIMIZE_SUPPORT_OLD_NPC_SCRIPT_FORMAT

// 게임 옵션 저장한 것을 읽지 못하는 버그 : hcsung, 2013-11-08
#define X2OPTIMIZE_MASS_FILE_FIRST_BUGFIX // 기본으로 적용토록 하고 매크로는 주석처리, robobeg
// linemap 관련 버그 수정 및 최적화 : robobeg, 2013-11-08
#define X2OPTIMIZE_LINEMAP_OPTIMIZE_AND_BUG_FIX
// ara, chung 에서 particle handle 을 mesh 에서 지우려 하는 버그 수정 : robobeg, 2013-11-08
#define X2OPTIMIZE_ARA_MESH_DESTROY_BUG_FIX
// 렌더링 게임 옵션 바꾼 뒤 크래쉬발생할 수 있는 버그 수정 : robobeg, 2013-11-08
#define X2OPTIMIZE_GAMEOPTION_BUGFIX
// attacker 가 user/npc 일 때 구분 처리 제대로 안 되는 버그 수정 : robobeg, 2013-11-08
#define X2OPTIMIZE_UNITTYPE_BUG_FIX
// X2ServerProtocol 쪽에서 multithread safety 문제로 크래쉬 발생하는 오류 수정 : robobeg, 2013-11-08
#define X2OPTIMIZE_X2SERVERPROTOCOL_MULTITHREAD_CRASH_BUG_FIX
// 이펙트를 육탄공격으로 캔슬하는 것 동작하지 않는 오류 수정, 최적화 버그 아님 : robobeg : 2013-11-13
#define X2OPTIMIZE_EFFECT_TO_UNIT_BUG_FIX
// 필드 이펙트를 유저가 달고 다니는 버그 수정, 최적화 버그 아님 : robobeg : 2013-11-13
#define X2OPTIMIZE_CONFUSE_DIFFERENT_PARTICLE_SYSTEMS_BUG_FIX
// 이펙트셋에서의 잠재적인 NULL 체크 버그 fix  : robobeg : 2013-11-20
#define X2OPTIMIZE_EFFECTSET_NULL_CHECK_BUG_FIX
// 비방장으로 필드진입시 start state 실행안되는 버그 수정  : robobeg : 2013-11-20
#define X2OPTIMIZE_NPCNONHOST_START_STATE_BUG_FIX
// 탈것을 타고 벽에 돌진한 뒤 빠져나오지 못하는 버그 수정(기존오류) : robobeg, 2013-11-21
#define X2OPTIMIZE_WALL_TRAP_BUG_FIX
// 락온 이펙트 충돌검사시 크래쉬 버그 수정 : robobeg, 2013-11-21
#define X2OPTIMIZE_LOCKONDATA_COLLISION_CHECK_CRASH_BUG_FIX
// dynamic buffer 렌더링할 때 데이타를 2개로 나눠 지정할 수 있게 한다. ( circular array 지원 ) : robobeg 2013-11-21
#define X2OPTIMIZE_DYNAMICVB_SUPPORT_SPLIT_DATA
// 파티클 시스템 loop 를 외부로 노출시키면 발생할 수 있는 버그 : robobeg, 2013-12-03
#define X2OPTIMIZE_PARTICLE_AND_ETC_INFINITE_LOOP_BUG_FIX
// 파티클 시스템 등에서 랙이 이벤트 타이밍보다 커질 때 발생하는 velocity 누적 오류 수정 : robobeg, 2013-12-09
#define X2OPTIMIZE_PARTICLE_AND_ETC_SIMULATION_VELOCITY_ACCUM_BUG_FIX

// 스킨메쉬 크래쉬 버그 수정, 기존 버그. 왜 이런 일이 발생하는가? : robobeg, 2013-12-04
#define X2OPTIMIZE_SKIN_ANIM_MESH_CRASH_BUG_FIX
// CX2Eqip 크래쉬 버그 수정  : robobeg, 2013-12-04
#define X2OPTIMIZE_X2EQIP_CRASH_BUG_FIX
// CX2SlotItem 크래쉬 버그 수정  : robobeg, 2013-12-04
#define X2OPTIMIZE_X2SLOTITEM_CRASH_BUG_FIX
// CX2KTDGXSkinAnim 크래쉬 버그 수정 : robobeg, 2013-12-04
#define X2OPTIMIZE_KTDGXSKINANIM_CRAHSH_BUG_FIX
//

// TET, XET 전처리, 기본으로 적용
#define X2OPTIMIZE_TET_XET_PREPROCESSING
// Dialog, Linemap 등 LUA 에서 인터프리터 사용하지 않도록 포맷 수정, 기본으로 적용
#define X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING

// 언팩방지 적용... 패키지 옵션임 : robobeg, 2014-01-17
#define X2OPTIMIZE_APPLY_UNPACK_HACK_PREVENTION

#ifdef  X2OPTIMIZE_APPLY_UNPACK_HACK_PREVENTION

    #define _USE_LUAJIT_
    #if  defined(_SERVICE_) || defined(_IN_HOUSE_SERVICE_READY_QA_)
        #define X2OPTIMIZE_REMOVE_LUA_INTERPRETER_MODULE    
    #endif // defined(_SERVICE_) || defined(_IN_HOUSE_SERVICE_READY_QA_)
    #if !defined(DEBUG) && !defined(_DEBUG)
        #define X2OPTIMIZE_ACCELERATE_SHARED_NPC_LUA_BY_LUAJIT
    #endif
    // 주요 파일 암호화 강화
    #define X2OPTIMIZE_ENFORCE_IMPORTANT_DATA_ENCRYPTION
    // 주요 파일, 패키징시 압축 후 암호화하는 방식으로 변경
    #define X2OPTIMIZE_ENCRYPT_AFTER_COMPRESS

#endif  X2OPTIMIZE_APPLY_UNPACK_HACK_PREVENTION

#if     defined(X2OPTIMIZE_TET_XET_PREPROCESSING) && defined(X2OPTIMIZE_REMOVE_LUA_INTERPRETER_MODULE)
#define X2OPTIMIZE_DISABLE_LUA_MULTITHREADING
#endif  //defined(X2OPTIMIZE_TET_XET_PREPROCESSING) && defined(X2OPTIMIZE_REMOVE_LUA_INTERPRETER_MODULE)

// 2개의 인접한 mass file 읽기 지원, 텍스쳐와 TET 파일 로딩 속도 개선
#define X2OPTIMIZE_SUPPORT_LOADING_TWO_ADJACENT_MASS_FILES

// 해킹툴 리스트 체크시 멀티쓰레드 접근에 의한 크래쉬 방지한다.
#define X2OPTIMIZE_HACKLIST_CHECK_MULTITHREAD_CRASH_BUG_FIX
// 프리타입 폰트를 위한 메모리 절약
#define X2OPTIMIZE_FREE_TYPE_FONT_MEMORY
// 백그라운드 로딩 쓰레드가 좀 더 협조적으로...
#define X2OPTIMIZE_COOPERATIVE_BACKGROUND_RESOURCE_LOADING
// 일반적인 thread 안정성 개선
#define X2OPTIMIZE_GENERAL_MULTITHREAD_RACE_BUG_FIX
// COLLECTHACKINFO thread 의 thread 안정성 개선
#define X2OPTIMIZE_COLLECTHACKINFO_MULTITHREAD_DAMAGE_HEAP_BUG_FIX
// CKTDXLog 클래스 개체 ( g_CKTDXLog ) 의 thread safety 보장
#define X2OPTIMIZE_KTDXLOG_ENFORCE_THREAD_SAFETY
// KTDGLineMap buffer overrun 버그 수정
#define X2OPTIMIZE_KTDGLINEMAP_BUFFER_OVERRUN_BUG_FIX
// SERVER TIME OUT 로그 출력 무시, 컴파일 제대로 되었나 확인
//#define X2OPTIMIZE_IGNORE_SERVER_TIME_OUT_LOG
// 패키징시 uncompress 에러 체크한다. 불필요한 크래쉬를 줄이며, Kom 오류감지나 핵 디텍션으로 활용될 수 있다.
#define X2OPTIMIZE_ZLIB_UNCOMPRESS_ERROR_CHECK
// 반디 에서 KTDGDynamicVBManager 사용하도록 수정 : XP 머신에서 크래쉬 방지, robobeg - 2014-01-23
#define X2OPTIMIZE_BANDI_DYNAMICVB
// 게임 종료상황에서 죽는 버그 수정
#define X2OPTIMIZE_X2GAME_RELEASE_CRASH_BUG_FIX
// 핵체크 프로세스 셋 업데이트하면서 멀티쓰레드 이슈로 발생하는 크래쉬 수정
#define X2OPTIMIZE_PROCESS_LIST_MULTITHREAD_CRASH_BUG_FIX
// 베스마 돌 떨어지는 연출신에서 크래쉬 버그 수정
#define X2OPTIMIZE_SLIDE_SHOT_NPC_SELF_CRASH_BUG_FIX


#ifndef _SERVICE_

// 로컬 파일에 대해서는 xor encrypt 적용되지 않도록 수정
#define X2OPTIMIZE_INDICATE_LOCAL_MASSFILE
//#define X2OPTIMIZE_VERIFY_NPC_SCRIPT_CONSISTENCY

//#define X2OPTIMIZE_TCP_RELAY_TEST//TCP Relay 테스트용
//#define X2OPTIMIZE_UDP_PACKET_SEND_ME_VIA_NETWORK
//#define X2OPTIMIZE_ONE_SIMUL_ONE_RENDER_TEST
//#define X2OPTIMIZE_RENDER_BOUNDING_SPHERE_TEST
//#define X2OPTIMIZE_DAMAGE_EFFECT_TEST
//#define X2OPTIMIZE_VIEWDISTANCE_TEST
//#define X2OPTIMIZE_DYNAMICVB_DISCARDCOUNT_LOG




//vtune 전용
//#ifdef _VTUNE_
//#define MASS_FILE_FIRST
//#define X2OPTIMIZE_REFERENCE_RESOURCE_NEW_FOLDER_FOR_VTUNE
//#endif//_VTUNE_

#endif//_SERVICE_


//
// 기술지원팀 최적화 작업
// -----------------------------------------------------------------------------

//
// -----------------------------------------------------------------------------
// OpenTest 2번 서버 ---------------------------------------------------------------------
// 
#ifdef _OPEN_TEST_2_ // 오픈 테스트 2번 서버용 Define
	// 아이템 치트로 사는 인터페이스
//	#define ITEM_CHEAT_POPUP_TEST // 해외팀 제거

//	#include  "OpenTest2.h"		// Always.h 처럼 작동합니다. // 해외팀 제거
#endif // _OPEN_TEST_2_		




// -----------------------------------------------------------------------------

// InHouse ---------------------------------------------------------------------
#ifdef _IN_HOUSE_ 

 	#include "InHouseEtc.h"	// 사내 툴 및 기타 기능들....
 	#include "InHouse1.h"	// 김종훈
 	#include "InHouse2.h"	// 김현철
 	#include "InHouse3.h"	// 김태환
 	#include "InHouse4.h"	// 강정훈
 	#include "InHouse5.h"	// 오현빈
	#include "InHouse6.h"	// 김창한

#ifdef WORLD_TOOL
	#undef ADD_PET_INVENTORY_BUTTON
	#undef PET_INVENTORY_BUG_FIX_01
	//#undef PET_AURA_SKILL
	#undef WINDOW_SYSTEM_BUTTON_FUNC
	//#undef COME_BACK_REWARD
	//#undef SERV_SOCKET_NEW
	#undef MACHINE_ID
	#undef SEASON3_MONSTER_2011_7
	//#undef NEW_HENIR_TEST
	#undef GRACE_OF_EL
	//#undef ELSWORD_WAY_OF_SWORD	
	//#undef UPGRADE_RAVEN
	//#undef SECRET_VELDER
	//#undef EVE_ELECTRA
	//#undef ADD_GAME_STAGE_DELETE_DAMAGEEFFECT
	#undef ADD_STATE_EXTRA_ATTACK
	//#undef SERV_ADD_CHUNG_SHELLING_GUARDIAN
	//#undef SERV_ADD_ARME_BATTLE_MAGICIAN
	//#undef ELSWORD_WAY_OF_SWORD
	
	//#undef CHUNG_SECOND_CLASS_CHANGE
	//#undef CHUNG_FIRST_CLASS_CHANGE
	#undef X2OPTIMIZE_ITEM_TEMPLET_PREPROCESSING
	//#undef X2OPTIMIZE_MASS_FILE_MANAGER_REAL_FILE_ONLY
	#undef USE_FREE_TYPE
	// commonpacket.h 파일에서 직접 처리해야함
	//#undef SERV_PET_SYSTEM
	//#undef SERV_SHIP_DUNGEON
	//#undef SERV_WORLD_TRIGGER_RELOCATION
	//#undef SERV_TOONILAND_CHANNELING_EVENT
	//#undef SERV_DLL_LIST_CHECK_BEFOR_LOADING
	//#undef SERV_MACHINE_ID_BLOCK
	//#undef SERV_MACHINE_ID_DUPLICATE_CHECK
	//#undef SERV_MACHINE_ID_BLOCK_UPDATE
	//#undef SERV_MACHINE_ID_CHECK_BEFOR_LOADING
	#undef SERV_NEW_ITEM_SYSTEM_2013_05
	#undef X2OPTIMIZE_MASS_FILE_FIRST_BUGFIX
	#define BUG_TRAP

//////////////////////////////////////////////////////////////////////////
// 바나나몬에서 사용 가능하도록 예외처리
//#define BANANA_EXCEPTION

#ifdef BANANA_EXCEPTION
	#define MASS_FILE_FIRST			// 실제 파일보다 kom파일에서 먼저 찾기
#endif // BANANA_EXCEPTION
//////////////////////////////////////////////////////////////////////////
	

#endif

#ifdef X2TOOL
	#define SHOW_LINEMAP_FILE_NAME
	#define CHANGE_KEY_DEVICE	
	//#define ADD_POSTEFFECT

	
	#undef NO_P2P_NO_GAME	
	//#undef CHECK_KOM_FILE_ON_LOAD
	//#undef MORE_INFO_ABOUT_HACK
	//#undef CHECK_FROM_DLLMANAGER
	//#undef DLL_MANAGER
	//#undef CHECK_ALL_WINDOW
	//#undef CHECK_THREAD_WND
	//#undef CHECK_FOREGROUNDWND
	//#undef DESK_THREAD_WINDOW
	//#undef ADD_COLLECT_CLIENT_INFO
	//#undef COLLECTION_MODULE
	//#undef SYS_INFO
	#undef MACHINE_ID
#endif

#endif _IN_HOUSE_
// -----------------------------------------------------------------------------


#ifdef _NEXON_KR_

	#define NX_ENDING_FLASH					// 끝날 때 나오는 광고

#endif _NEXON_KR_

// 해외팀 추가
#define XOR_KEY0 0xc6f8aa02
#define XOR_KEY1 0x2647abdc
#define XOR_KEY2 0x9800bbef


#ifndef STRICT
#define STRICT
#endif

// If app hasn't chosen, set to work with Windows 98, Windows Me, Windows 2000, Windows XP and beyond
#ifndef WINVER
#define WINVER         0x0410
#endif
#ifndef _WIN32_WINDOWS
#define _WIN32_WINDOWS 0x0410 
#endif

#ifndef _WIN32_WINNT
#define _WIN32_WINNT   0x0500 
#endif

#ifndef DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#endif

#pragma warning (disable: 4702)
#pragma warning (disable: 4995)
#pragma warning( disable : 4100 ) // disable unreference formal parameter warnings for /W4 builds

#include <Winsock2.h>
#include <wininet.h>
#include <windows.h>


#include <assert.h>
#include <wchar.h>
#include <commctrl.h> // for InitCommonControls() 
#include <shellapi.h> // for ExtractIcon()
#include <math.h>      
#include <limits.h>      
#include <stdio.h>
#include <time.h>
#include <process.h>
#include <io.h>
#include <shldisp.h>
#include <malloc.h>
//{{ robobeg : 2009-8-19
#include <atlbase.h> // for CComPtr and CComQIPtr
//}} robobeg : 2009-8-19

//////////////////////////////////////////////////////////////////////////
//현재 실행중인 프로세스를 찾아내기위한 함수를 쓰기위해
#pragma comment( lib, "Kernel32.lib" )
#include <TlHelp32.h>
//////////////////////////////////////////////////////////////////////////


#include "KSuperAssert.h"
#include "CrashRpt.h"

#ifndef DLL_BUILD		// 10.03.11 태완 : DLL Build시 다른 DLL에 대한 Dependancy 제거
#include "KncFirewall.h"

// nProtect 오류 메일 보내기
#include "../X2LIB/X2SMTPMail.h"
#pragma comment( lib, "MailMIME.lib" )
#pragma comment( lib, "MailSMTP.lib" )
#endif

#ifdef PROFILE_BUILD
	#include "../Profiler/KProfileMan.h"
#else
	#define KTDXPROFILE()
	#define KTDXPROFILE2(name)
	#define KTDXPROFILE_BEGIN(name)
	#define KTDXPROFILE_END()
#endif

#include "../X2/KOGGamePerformanceCheckDefine.h"

// CRT's memory leak detection
#if defined(DEBUG) || defined(_DEBUG)
	#include <crtdbg.h>
#endif


//{{ seojt // 2008-10-15, 10:47
// Enable extra D3D debugging in debug builds if using the debug DirectX runtime.  
// This makes D3D objects work well in the debugger watch window, but slows down 
// performance slightly.
// "d3d9.h"를 include하기 전에 이 매크로를 활성화시켜 주어야 한다.
// "d3d9.h" 인클루드 후에 있던 정의를 "d3d9.h"를 인클루드하기 전으로
// 옮기다. - jintaeks on 2008-10-15, 10:49
#if defined(DEBUG) || defined(_DEBUG)
	#ifndef D3D_DEBUG_INFO
		#define D3D_DEBUG_INFO
	#endif
#endif
//}} seojt // 2008-10-15, 10:47
// Direct3D includes
#include <d3d9.h>
#include <d3dx9.h>
#ifdef CONVERSION_VS
#	include <dxerr.h>
#else CONVERSION_VS
#	include <dxerr9.h>
#endif CONVERSION_VS
#include <dinput.h>
#include <mmsystem.h>
#include <mmreg.h>
#ifdef CONVERSION_VS
//#	include <dplay8.h>
#else CONVERSION_VS
#include <dplay8.h>
#include <ddraw.h>
#include <dsound.h>
#include <dshow.h>
#endif CONVERSION_VS


#ifndef STRSAFE_NO_DEPRECATE
#pragma deprecated("strncpy")
#pragma deprecated("wcsncpy")
#pragma deprecated("_tcsncpy")
#pragma deprecated("wcsncat")
#pragma deprecated("strncat")
#pragma deprecated("_tcsncat")
#endif

#pragma warning( disable : 4996 ) // disable deprecated warning 
#include <strsafe.h>
#pragma warning( default : 4996 )

#include "zlib.h"

#include "DXUT.h"
#include "DXUTmisc.h"
#include "DXUTenum.h"
#include "DXUTmesh.h"
#include "DXUTgui.h"
#include "DXUTsettingsDlg.h"



#include <vector>
using std::vector;
#include <stack>
using std::stack;
#include <queue>
using std::queue;
#include <list>
using std::list;
#include <map>
using std::map;
#include <hash_map>
using stdext::hash_map;
#include <string>
using std::wstring;
using std::string;
using std::wstringstream;
using std::stringstream;
#include <fstream>
#include <math.h>
#include <iostream>
using std::wcout;
using std::cout;
#include <set>
using std::set;
//{{ robobeg : 2008-10-10
#include <bitset>
#include    <deque>
#include    <hash_set>
#include    <hash_map>
#include	<boost/test/utils/foreach.hpp>
#include    <boost/foreach.hpp>
#include    <boost/static_assert.hpp>
#include    <boost/type_traits/is_base_of.hpp>
//}} robobeg : 2008-10-10

#include <sys/stat.h>
#include <boost/noncopyable.hpp>
#include <boost/pool/object_pool.hpp>
#include <boost/array.hpp>

#ifdef BOOST_SINGLETON_POOL_TEST
	#include <boost/pool/singleton_pool.hpp>
#endif BOOST_SINGLETON_POOL_TEST


#include <boost/shared_ptr.hpp>
#include <boost/weak_ptr.hpp>
#include <boost/enable_shared_from_this.hpp>
#include <boost/scope_exit.hpp>
#include <boost/circular_buffer.hpp>
#include <boost/intrusive_ptr.hpp>

#ifdef USE_FREE_TYPE
#include <ft2build.h>
#include <freetype/freetype.h>
#include <freetype/ftbitmap.h>
#pragma comment( lib, "freetype2411.lib" )
#endif USE_FREE_TYPE


#if defined(DEBUG) || defined(_DEBUG)

	// ASSERTwnx
	//
	#if !defined(ASSERT)
		#define ASSERT(exp)         _ASSERTE(exp)
	#endif // #if !defined(ASSERT)

	#ifndef V
		#define V(x)           { hr = x; if( FAILED(hr) ) { DXUTTrace( __FILE__, (DWORD)__LINE__, hr, L#x, true ); } }
	#endif
	#ifndef V_RETURN
		#define V_RETURN(x)    { hr = x; if( FAILED(hr) ) { return DXUTTrace( __FILE__, (DWORD)__LINE__, hr, L#x, true ); } }
	#endif


    #if !defined(TRACE)
        inline void _tracew(const WCHAR* fmt_, ...)
        {
            WCHAR   out[4096];
            va_list argList;

            va_start( argList, fmt_ );
            //StringCchVPrintfW( out, ARRAY_SIZE( out ), fmt_, argList );
#ifdef	CONVERSION_VS
			::vswprintf_s( out, _countof(out), fmt_, argList );
#else	CONVERSION_VS
			::vswprintf( out, fmt_, argList );
#endif	CONVERSION_VS
            va_end( argList );
            ::OutputDebugStringW( out );
        }//_tracew()

        inline void _tracea(const char* pszFormat_, ...)
        {
            char    out[4096];
			ZeroMemory( out, 4096 );
            va_list argList;

            va_start( argList, pszFormat_ );
            //StringCchVPrintfA( out, ARRAY_SIZE( out ), pszFormat_, argList );
#ifdef	CONVERSION_VS
			::vsprintf_s( out, _countof(out), pszFormat_, argList );
#else	CONVERSION_VS
			::vsprintf( out, pszFormat_, argList );
#endif	CONVERSION_VS
            va_end( argList );
            ::OutputDebugStringA( out );
        }//_tracea()
        #if !defined(TRACEA)
        #define TRACEA              _tracea
        #endif // #if !defined(TRACEA)
        #define TRACEW              _tracew

    #ifdef UNICODE // 2005-5-2, 11:40:58
    #define TRACE               _tracew
    #else
    #define TRACE               _tracea
    #endif // #ifdef UNICODE // 2005-5-2, 11:40:58
    #endif // #if !defined(TRACE)

#else

	#if !defined(ASSERT)
		#define ASSERT(exp)
	#endif // #if !defined(ASSERT)

	#ifndef V
		#define V(x)           { hr = x; }
	#endif
	#ifndef V_RETURN
		#define V_RETURN(x)    { hr = x; if( FAILED(hr) ) { return hr; } }
	#endif

    #if !defined(TRACE)
        //#define TRACE               1 ? (void)0 :
        /** The __noop intrinsic specifies that a function should be ignored and the argument list
            be parsed but no code be generated for the arguments. It is intended for use in global
            debug functions that take a variable number of arguments.
            - jintaeks on 2008-03-04, 10:00 */
        #define TRACE               __noop
        #if !defined(TRACEA)
        //#define TRACEA              1 ? (void)0 :
        #define TRACEA              __noop
        #endif // #if !defined(TRACEA)
        //#define TRACEW              1 ? (void)0 :
        #define TRACEW              __noop
    #endif // #if !defined(TRACE)

#endif

#ifdef  X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR

#define IMPLEMENT_INTRUSIVE_PTR(CLASS) \
namespace boost { \
    inline void    intrusive_ptr_add_ref( CLASS* p ) { if ( p )    p->AddRef(); } \
    inline void    intrusive_ptr_release( CLASS* p ) { if ( p )    p->Release(); } \
}

#else   X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR

#define IMPLEMENT_INTRUSIVE_PTR(CLASS)

#endif  X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR


#ifdef  X2OPTIMIZE_STL_CONTAINER_USAGE
template <class Container>
inline typename Container::iterator EraseUnorderlyUsingSwap( Container& container, typename Container::iterator iter )
{
	typename Container::iterator iterLast = container.end();
	iterLast--;
	if ( iterLast == iter )
	{
		return	container.erase( iter );
	}//if
	swap( *iter, *iterLast );
	Container::size_type dist = iter - container.begin();
	container.erase( iterLast );
	return	container.begin() + dist;
}

#endif  X2OPTIMIZE_STL_CONTAINER_USAGE

//{{ seojt // 2008-10-15, 10:27
//------------------------------------------------------------------------------
// CRT debug macros
//
#ifndef INIT_CRTDEBUG
/** 메모리 할당과 해제 요청이 있을 때마다 모든 메모리를 검사해서
    overwrite나 underwrite를 발견하고 싶으면 flag_에

        INIT_CRTDEBUG(_CRTDBG_CHECK_ALWAYS_DF);

    를 명시한다.
    일반적으로
    
        INIT_CRTDEBUG(0)

    처럼 사용한다.
    - jintaeks on 2008-03-20, 10:36 */
#define INIT_CRTDEBUG(flag_)    ::_CrtSetDbgFlag(_CRTDBG_ALLOC_MEM_DF | _CRTDBG_LEAK_CHECK_DF | flag_)
#endif // #ifndef INIT_CRTDEBUG


/** @example    ASSERT_MEMORY()
	@code

    #include "KJohnGen.h"
    #include <iostream>

    void main()
    {
        INIT_CRTDEBUG(0);

        int*    p = new int;
        delete p;

        *p = 3;             // using after deletion
        ASSERT_MEMORY();    // see and check call stack window
        delete p;
    }//main()

	@endcode
*/
// ASSERT_MEMORY()가 제대로 동작하기 위해서는 먼저 INIT_CRTDEBUG()가 호출된 상태여야 한다.
#ifndef ASSERT_MEMORY
#define ASSERT_MEMORY()     ASSERT( ::_CrtCheckMemory() )
#endif // #ifndef ASSERT_MEMORY


/** @example    BREAK_ALLOC()
	@code

  //------------------------------------------------------------------------------
  //
  1) memory leak example:

    #include "KJohnGen.h"
    #include <iostream>

    void main()
    {
        INIT_CRTDEBUG(0);

        int*    p = new int;

        *p = 3;
    }//main()

    // debug message:
    Detected memory leaks!
    Dumping objects ->
    {44} normal block at 0x00372DA8, 4 bytes long.
    Data: <    > 03 00 00 00
    Object dump complete.

    // @note    allocation number is {44}, so you can set break point at 44th alloc
    //          see below example


  //------------------------------------------------------------------------------
  //
  2) break on mal-alloc {44}:

    #ifdef PROJECT_PCH
    #define _TOSTR1(x)    #x
    #define _TOSTR(x)     _TOSTR1(x)
    #include _TOSTR(PROJECT_PCH)
    #endif // PROJECT_PCH
    #include "KJohnGen.h"
    #include <iostream>

    void main()
    {
        BREAK_ALLOC( 44 ); // install break CRT point condition
        INIT_CRTDEBUG(0);

        int*    p = new int;

        *p = 3;
    }//main()

	@endcode
*/
// INIT_CRTDEBUG()가 보고한 메모리 블록에 break point를 건다.
#ifndef BREAK_ALLOC
#define BREAK_ALLOC(line_)   ::_CrtSetBreakAlloc( line_ )
#endif // #ifndef BREAK_ALLOC
//}} seojt // 2008-10-15, 10:27






#ifndef DMLEE_NOTE
	#ifdef DMLEE_ONLY
		#define DMLEE_NOTE(msg_) message ( __FILE__ "(" LINE(__LINE__)  "): [DMLEE_NOTE] " msg_ )
		#pragma DMLEE_NOTE( "comment out #define DMLEE_ONLY" )
	#else
		#define DMLEE_NOTE(msg_) message( "" )
	#endif DMLEE_ONLY
#endif DMLEE_NOTE



#define ARRAY_SIZE(a)       (sizeof(a)/sizeof((a)[0]))

#ifndef SAFE_CALL
#define SAFE_CALL(p)			if(p) p
#endif    
#ifndef SAFE_DELETE
#define SAFE_DELETE(p)			{ if(p) { delete (p);     (p)=NULL; } }
#endif    
#ifndef SAFE_DELETE_ARRAY
#define SAFE_DELETE_ARRAY(p)	{ if(p) { delete[] (p);   (p)=NULL; } }
#endif    
#ifndef SAFE_RELEASE
#define SAFE_RELEASE(p)			{ if(p) { (p)->Release(); (p)=NULL; } }
#endif
#ifndef SAFE_CLOSE
#define SAFE_CLOSE(p)			{ if(p) { g_pKTDXApp->GetDeviceManager()->CloseDevice( (p)->GetDeviceID() );     (p)=NULL; } }
#endif

//{{ robobeg : 2008-01-05

#ifndef SAFE_FREE
#define SAFE_FREE(p)        { if(p) { ::free(p); (p)=NULL; } }
#endif // #ifndef SAFE_FREE

#ifndef SAFE_REALLOC
#define SAFE_REALLOC(p,s)   \
{   if((s)==0){ SAFE_FREE(p); }   \
else if (!(p))    { (p) = ::malloc(s); ASSERT(p); } \
else {  (p) = ::realloc((p),(s)); ASSERT(p); } }
#endif // #ifndef SAFE_REALLOC

#ifndef SAFE_TYPEDREALLOC
#define SAFE_TYPEDREALLOC(type,p,s)   \
{   if((s)==0){ SAFE_FREE(p); }   \
else if (!(p))    { (p) = (type*) ::malloc((s) * sizeof(type)); ASSERT(p); } \
else {  (p) = (type*) ::realloc((p), (s) * sizeof(type)); ASSERT(p); } }
#endif // #ifndef SAFE_TYPEDREALLOC

//}} robobeg : 2008-01-05

#ifndef SAFE_DELETE_DIALOG
//{{ robobeg : 2009-01-07
//#define SAFE_DELETE_DIALOG(p)	{ DialogLog("SAFE_DELETE_DIALOG"); if(p) { g_pKTDXApp->GetDGManager()->GetDialogManager()->DeleteDlg( (p) );		 (p)=NULL; } }
//#define SAFE_DELETE_DIALOG(p)   { DialogLog("SAFE_DELETE_DIALOG"); if ( p ) { bool bRet = g_pKTDXApp->GetDGManager()->GetDialogManager()->DeleteDlg(p); ASSERT( bRet ); (p)=NULL; } }
#define SAFE_DELETE_DIALOG(p)   { DialogLog("SAFE_DELETE_DIALOG"); if ( p != NULL ) { bool bRet = g_pKTDXApp->GetDGManager()->GetDialogManager()->DeleteDlg(p); ASSERT( bRet ); (p)=NULL; } }
//}} robobeg : 2009-01-07
#endif

//{{ seojt // 2009-8-19, 17:21
#ifndef SAFE_DELETE_DIALOG_HANDLE
#define SAFE_DELETE_DIALOG_HANDLE(p)    { CKTDGUIDialog::Destroy(p.GetHandle()); p.Invalidate(); }
#endif // SAFE_DELETE_DIALOG_HANDLE
//}} seojt // 2009-8-19, 17:21

//{{ seojt // 2009-1-13, 15:44
#ifndef SAFE_DELETE_KTDGOBJECT
#define SAFE_DELETE_KTDGOBJECT(p)   { if(p) { CKTDGObject::DeleteKTDGObject(p); (p)=NULL;} }
#endif // SAFE_DELETE_KTDGOBJECT
//}} seojt // 2009-1-13, 15:44


//{{ seojt // 2009-1-13, 15:44
#ifndef SHARED_POINTER_CAST
#define SHARED_POINTER_CAST(TARGET_TYPE,sharedPointer)     boost::static_pointer_cast<TARGET_TYPE>( sharedPointer )
#endif // SHARED_POINTER_CAST()
//}} seojt // 2009-1-13, 15:44


//#ifndef SAFE_DELETE_XMESH_PLAYER_INSTANCE
//#define SAFE_DELETE_XMESH_PLAYER_INSTANCE(xmesh,p)	{ if(p) { (xmesh)->DestroyInstance( (p) );					 (p)=NULL; } }
//#endif
#ifndef CREATE_VECTOR3
#define CREATE_VECTOR3(v,a,b,c)	{ D3DXVECTOR3 (v); (v).x = (a); (v).y = (b); (v).z = (c); }
#endif  
#ifndef INIT_VECTOR3
#define INIT_VECTOR3(v,a,b,c)	{ (v).x = (a); (v).y = (b); (v).z = (c); }
#endif  
#ifndef CREATE_VECTOR2
#define CREATE_VECTOR2(v,a,b)	{ D3DXVECTOR2 (v); (v).x = (a); (v).y = (b); }
#endif  
#ifndef INIT_VECTOR2
#define INIT_VECTOR2(v,a,b)		{ (v).x = (a); (v).y = (b); }
#endif
#ifndef INIT_COLOR
#define INIT_COLOR(v,red,green,blue,alpha)		{ (v).r = (red); (v).g = (green); (v).b = (blue); (v).a = (alpha); }
#endif

#define SETVECTOR4(vector,_x,_y,_z,_w) {vector.x = _x; vector.y = _y; vector.z = _z; vector.w = _w;}
#define SETVECTOR3(vector,_x,_y,_z) {vector.x = _x; vector.y = _y; vector.z = _z;}
#define SETVECTOR2(vector,_x,_y) {vector.x = _x; vector.y = _y;}





static const D3DXVECTOR3 Y_AXIS( 0.f, 1.f, 0.f);





struct TimeLimited
{
	float m_fTimeLeft;

	virtual void OnTimeOutCallBack() {};

	virtual void OnFrameMove( double fTime, float fElapsedTime )
	{
		if( m_fTimeLeft > 0.f )
		{
			m_fTimeLeft -= fElapsedTime;

			if( m_fTimeLeft <= 0.f )
			{
				m_fTimeLeft = 0.f; 
				OnTimeOutCallBack();
			}
		}
	}


};

struct KTDGSphere
{
	D3DXVECTOR3	center;
	float		fRadius;
};

extern double g_NowTime;




#ifdef APPLY_THEMIDA
#	include "../x2lib/ThemidaSDK.h"
#endif


#include "EnumToString.h"
#include <KncSingleton.h>
#include "KTDXRandomNumbers.h"
#include "KTDXStringTable.h"
#include "KVersionControl.h"

#include "KSystemTimer.h"

#include "ktdxsimplehandleinterface.h"
#include "KTDXLog.h"
#include "debug.h"

#ifndef DLL_BUILD
#include "KncFirewall.h"
#endif 

#include "KTDXErrorDefine.h"
#include "KGCMassFileBufferManager.h"
#include "KGCMassFileManager.h"
#include "CRC_32.h"
#include "KTDXCommonFunc.h"
#include "KTDXRecyclingArray.h"
//{{ robobeg : 2013-12-12
//#include "../luaLib/KLuaManager.h"
//#include "../luaLib/KLuaBinder.h"
#include "../LuaCommon/lua_tinker.h"
#include "../LuaCommon/KLuaManager.h"
#include "../LuaCommon/KLuaBinder.h"
#ifdef  X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING
#include "KLuaManagerProxy.h"
#endif  X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING
//}} robobeg : 2013-12-12

#ifndef X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING
inline void TableBind( KLuaManager* pLuaManager, KLuabinder* pLuaBinder )
{
	bool	retVal = true;
	int		index = 1;
	string	buffer;

	retVal = pLuaManager->GetValueUtf8(index,buffer);
	while( retVal == true )
	{
		HRESULT hr = pLuaBinder->DoString( buffer.c_str() );
		if( hr != S_OK )
			return;

		retVal = pLuaManager->GetValueUtf8(index,buffer);
		index++;
	}
}
#endif  X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING


#include "delegate.hpp"

#include "KProtectRefTable.h"
#include "KProtectedType.h"
#include "KPCHWebBrowser.h"
#include "KBrowserWrapper.h"
#include "KTDXTimer.h"
#include "KTDXThread.h"

#ifdef CLIENT_COUNTRY_ID
// 2013.05.22 lygan_조성욱 // 인도네시아 인증에서 사용할 용도
#include "../X2Lib/OnlyGlobal/ID/KNMBrowserWrapper.h"
#endif //AUTH_CJ_ID

#include "KTDXDeviceHolder.h"
#include "KTDXStage.h"

//#ifdef DYNAMIC_VERTEX_BUFFER_OPT
#include "KTDGDynamicVBManager.h"
//#endif

//{{ dmlee 2008.05.14 checksum 검사를 별도 스레드에서 하도록 하는 코드 테스트 중
//#include "KStringUtil.h"
#include "CSLock.h"
#include "KJohnThread.h"

#ifdef CHECKSUM_THREAD_TEST
	#include "KFileVerifier.h"
#endif CHECKSUM_THREAD_TEST
//}} dmlee 2008.05.14 checksum 검사를 별도 스레드에서

#ifdef KHELP_SYSTEM_TEST // 2008-10-23
#include "KHelpSystem.h"
#endif // KHELP_SYSTEM_TEST // 2008-10-23

//{{ robobeg : 2008-01-05
#include "KFileSerializer.h"
//}} robobeg : 2008-01-05

//{{ seojt // 2009-4-3, 11:53
/** CKTDGUIDialog에서 crash 발생으로, handle을 사용하는 방식으로 바꾸는 작업을 시작하다.
    : jintaeks on 2009-04-03, 11:54
*/
#include "KJohnObjMan.h"
#include "KHandle.h"
//}} seojt // 2009-4-3, 11:53

#include "KHangulPPWSelector.h"
#include "MinMax.h"
#include <boost/shared_ptr.hpp>
#include <boost/scope_exit.hpp>

#ifdef CONVERSION_VS
#if defined(DEBUG) || defined(_DEBUG)
#pragma comment( lib, "libxml-mdd.lib" )
#else
#pragma comment( lib, "libxml-md.lib" )
#endif
#endif CONVERSION_VS



#include "KTDXCollision.h"


class CKTDGObject;
#ifndef X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR
typedef boost::weak_ptr<CKTDGObject>		CKTDGObjectWeakPtr; 
typedef boost::shared_ptr<CKTDGObject>		CKTDGObjectPtr; 
#endif  X2OPTIMIZE_REMOVE_UNNECESSARY_SHARED_PTR


//#include "KTDXXET.h"

#include "KSmartNull.h"
#include "KObserverPtr.h"

#if defined(REFORM_ENTRY_POINT) && defined( MOVIE_TEST_BASE ) || defined( MOVIE_TEST ) 
// #ifdef MOVIE_TEST	 	// 13-11-11, 진입 구조 개편, kimjh, MOVIE_TEST 중 사용에 필요한 Define 을 MOVIE_TEST_BASE 로 변경

#include "BandiVideoLibrary.h"
#include "BandiVideoTexture_DX9.h"
#include "BandiVideoFileReader.h"
#include "BandiVideoSound_DS.h"

#endif // defined(REFORM_ENTRY_POINT) && defined( MOVIE_TEST_BASE ) || defined( MOVIE_TEST ) 
// #endif //  MOVIE_TEST	// 13-11-11, 진입 구조 개편, kimjh, MOVIE_TEST 중 사용에 필요한 Define 을 MOVIE_TEST_BASE 로 변경

#include "KTDXDevice.h"
#include "KTDXDeviceBaseTexture.h"
#ifdef  X2OPTIMIZE_TET_XET_PREPROCESSING
#include "KTDXDeviceTET_Preprocessing.h"
#include "KTDXDeviceXET_Preprocessing.h"
#endif  X2OPTIMIZE_TET_XET_PREPROCESSING
#include "KTDXDeviceTexture.h"
#include "KTDXDeviceXET.h"
#include "KTDXDeviceXMesh.h"
#include "KTDXDeviceXSkinMesh.h"

#include "KTDXDeviceRenderTargetTexture.h"
#include "KTDXDeviceSound.h"
#include "KTDXDeviceManager.h"

#include "KTDXEnumToLua.h"


#include "KTDGManager.h"
#include "KTDIManager.h"
#include "KTDSManager.h"
#ifdef CONVERSION_VS
#include "KTDNPacket.h"
#ifdef  SERV_KTDX_OPTIMIZE_NEW_UDP_CONNECTION_STRATEGY
#include "KTDNUDPStatisticData.h"
#endif  SERV_KTDX_OPTIMIZE_NEW_UDP_CONNECTION_STRATEGY
#include "KTDNUDP.h"

#else CONVERSION_VS
#include "KTDNManager.h"
#endif CONVERSION_VS

//{{ robobeg : 2008-01-05
#include "KTDXAnimationController.h"
//}} robobeg : 2008-01-05

#ifdef KTDGDEVICEFONT_SIZE_CACHE
#include "KExceptionSafeUtil.h"
#else
#if defined(CLIENT_COUNTRY_TH)
#include "KExceptionSafeUtil.h"
#endif 
#endif

//{{ 09-03-04.hoons. 기존 스샷대용 라이브러리
#ifdef TEST_SCREEN_CAPTURE
	#if defined(DEBUG) || defined(_DEBUG)
		#pragma comment( lib, "jpegD.lib" )
		#pragma comment( lib, "pngd.lib" )
		#pragma comment( lib, "cxImageD.lib" )
	#else
		#pragma comment( lib, "jpeg.lib" )
		#pragma comment( lib, "png.lib" )
		#pragma comment( lib, "CxImage.lib" )
	#endif
	#include "CXImage/ximage.h"
#endif
//}} hoons.


#include "KTDXApp.h"

extern CKTDXApp* g_pKTDXApp;

#endif
