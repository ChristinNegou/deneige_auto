import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Degrades des ecrans illustres (lancement, onboarding, carrousel
/// d'accueil). Les memes en theme clair et sombre : le texte pose dessus
/// est toujours [onGradient].
class PromoGradients {
  PromoGradients._();

  static const Color onGradient = Color(0xFFFFFFFF);

  static const List<Color> night = [Color(0xFF0E1C2B), Color(0xFF1F4E8C)];
  static const List<Color> teal = [Color(0xFF0F5F66), Color(0xFF1E9BB8)];
  static const List<Color> violet = [Color(0xFF2E2270), Color(0xFF6D4FD1)];
  static const List<Color> ember = [Color(0xFFB23A0B), Color(0xFFF26B1D)];

  static LinearGradient linear(List<Color> colors) => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: colors,
      );

  /// Melange de deux degrades (pendant le glissement entre deux pages).
  static List<Color> lerp(List<Color> a, List<Color> b, double t) => [
        Color.lerp(a[0], b[0], t)!,
        Color.lerp(a[1], b[1], t)!,
      ];
}

/// Illustrations 3D (assets/images/promo/, Fluent Emoji, licence MIT).
class PromoImages {
  PromoImages._();

  static const _dir = 'assets/images/promo';
  static const alarmClock = '$_dir/alarm_clock.png';
  static const automobile = '$_dir/automobile.png';
  static const birthdayCake = '$_dir/birthday_cake.png';
  static const bell = '$_dir/bell.png';
  static const checkMark = '$_dir/check_mark_button.png';
  static const constructionWorker = '$_dir/construction_worker.png';
  static const creditCard = '$_dir/credit_card.png';
  static const envelope = '$_dir/envelope.png';
  static const glowingStar = '$_dir/glowing_star.png';
  static const house = '$_dir/house.png';
  static const idCard = '$_dir/identification_card.png';
  static const key = '$_dir/key.png';
  static const locked = '$_dir/locked.png';
  static const mobilePhone = '$_dir/mobile_phone.png';
  static const pushpin = '$_dir/round_pushpin.png';
  static const shield = '$_dir/shield.png';
  static const snowflake = '$_dir/snowflake.png';
  static const snowman = '$_dir/snowman.png';
  static const calendar = '$_dir/spiral_calendar.png';
  static const worldMap = '$_dir/world_map.png';
  static const balanceScale = '$_dir/balance_scale.png';
  static const bank = '$_dir/bank.png';
  static const bookmarkTabs = '$_dir/bookmark_tabs.png';
  static const cameraWithFlash = '$_dir/camera_with_flash.png';
  static const cardIndexDividers = '$_dir/card_index_dividers.png';
  static const chartIncreasing = '$_dir/chart_increasing.png';
  static const chequeredFlag = '$_dir/chequered_flag.png';
  static const clipboard = '$_dir/clipboard.png';
  static const cloudWithSnow = '$_dir/cloud_with_snow.png';
  static const compass = '$_dir/compass.png';
  static const dollarBanknote = '$_dir/dollar_banknote.png';
  static const gear = '$_dir/gear.png';
  static const gemStone = '$_dir/gem_stone.png';
  static const hammerAndWrench = '$_dir/hammer_and_wrench.png';
  static const hourglassNotDone = '$_dir/hourglass_not_done.png';
  static const lightBulb = '$_dir/light_bulb.png';
  static const memo = '$_dir/memo.png';
  static const moneyBag = '$_dir/money_bag.png';
  static const oldKey = '$_dir/old_key.png';
  static const pageFacingUp = '$_dir/page_facing_up.png';
  static const partyPopper = '$_dir/party_popper.png';
  static const pencil = '$_dir/pencil.png';
  static const receipt = '$_dir/receipt.png';
  static const robot = '$_dir/robot.png';
  static const satelliteAntenna = '$_dir/satellite_antenna.png';
  static const scroll = '$_dir/scroll.png';
  static const snowboarder = '$_dir/snowboarder.png';
  static const sparkles = '$_dir/sparkles.png';
  static const speechBalloon = '$_dir/speech_balloon.png';
  static const sportUtilityVehicle = '$_dir/sport_utility_vehicle.png';
  static const stopwatch = '$_dir/stopwatch.png';
  static const ticket = '$_dir/ticket.png';
  static const trophy = '$_dir/trophy.png';
  static const warning = '$_dir/warning.png';
}

/// Une petite illustration autour de l'image principale d'une scene.
class SceneAccent {
  final String asset;

  /// Position dans la scene (-1..1 sur chaque axe).
  final Alignment alignment;
  final double size;
  final double angle;

  const SceneAccent(
    this.asset, {
    required this.alignment,
    this.size = 64,
    this.angle = 0,
  });
}

/// Une image principale entouree de petites images, qui flottent
/// doucement (immobiles si le telephone reduit les animations).
class IllustrationScene extends StatefulWidget {
  final String main;
  final double mainSize;
  final List<SceneAccent> accents;

  /// Halo clair derriere l'image principale.
  final bool halo;

  const IllustrationScene({
    super.key,
    required this.main,
    this.mainSize = 180,
    this.accents = const [],
    this.halo = true,
  });

  @override
  State<IllustrationScene> createState() => _IllustrationSceneState();
}

class _IllustrationSceneState extends State<IllustrationScene>
    with SingleTickerProviderStateMixin {
  late final AnimationController _float = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 4),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.of(context).disableAnimations) {
      _float.stop();
    } else if (!_float.isAnimating) {
      _float.repeat();
    }
  }

  @override
  void dispose() {
    _float.dispose();
    super.dispose();
  }

  /// Decalage vertical d'une image : une vague lente, decalee par image.
  double _bob(int index, double amplitude) =>
      math.sin((_float.value + index * 0.27) * 2 * math.pi) * amplitude;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _float,
      builder: (context, _) {
        return Stack(
          alignment: Alignment.center,
          clipBehavior: Clip.none,
          children: [
            if (widget.halo)
              Container(
                width: widget.mainSize * 1.25,
                height: widget.mainSize * 1.25,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: PromoGradients.onGradient.withValues(alpha: 0.10),
                ),
              ),
            Transform.translate(
              offset: Offset(0, _bob(0, 6)),
              child: SceneImage(widget.main, size: widget.mainSize),
            ),
            for (int i = 0; i < widget.accents.length; i++)
              Align(
                alignment: widget.accents[i].alignment,
                child: Transform.translate(
                  offset: Offset(0, _bob(i + 1, 9)),
                  child: Transform.rotate(
                    angle: widget.accents[i].angle,
                    child: SceneImage(
                      widget.accents[i].asset,
                      size: widget.accents[i].size,
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

/// Une illustration decorative (ignoree par les lecteurs d'ecran).
class SceneImage extends StatelessWidget {
  final String asset;
  final double size;

  const SceneImage(this.asset, {super.key, required this.size});

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      asset,
      width: size,
      height: size,
      fit: BoxFit.contain,
      filterQuality: FilterQuality.medium,
      excludeFromSemantics: true,
    );
  }
}
