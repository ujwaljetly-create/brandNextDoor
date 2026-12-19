import 'dart:async';

import 'package:brand_next_door/features/social/services/social_draft_service.dart';
import 'package:brand_next_door/features/social/widgets/social_draft_workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _TestSession implements SocialDraftSession {
  @override
  String? get currentUid => 'seller';

  @override
  Stream<String?> get uidChanges => const Stream<String?>.empty();
}

class _TestGateway implements SocialDraftGateway {
  _TestGateway({this.drafts = const [], this.remaining = 10});

  final List<Map<String, dynamic>> drafts;
  final int remaining;
  final requests = <Map<String, dynamic>>[];
  final replies = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> manage(Map<String, dynamic> data) async => {
    'drafts': drafts,
    'captionEnabled': true,
    'remaining': remaining,
  };

  @override
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    requests.add(Map<String, dynamic>.from(data));
    return replies.removeAt(0);
  }
}

Finder _field(String label) => find.byWidgetPredicate(
  (widget) => widget is TextField && widget.decoration?.labelText == label,
);

String _value(WidgetTester tester, String label) =>
    tester.widget<TextField>(_field(label)).controller!.text;

Future<void> _mount(WidgetTester tester, _TestGateway gateway) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: SocialDraftWorkspace(
            uid: 'seller',
            brandName: 'Test Bakery',
            brandContext: 'Homemade cupcakes',
            gateway: gateway,
            session: _TestSession(),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> _enterIdea(WidgetTester tester) async {
  final idea = _field('What would you like to promote?');
  await tester.ensureVisible(idea);
  await tester.enterText(idea, 'New cupcakes this weekend');
}

Map<String, dynamic> _draft({String caption = 'Our new cupcakes are here!'}) => {
  'id': '00000000000000000000000000000001',
  'version': 1,
  'updatedAt': 1,
  'brandName': 'Saved Bakery',
  'brandContext': 'Handmade treats',
  'idea': 'Weekend launch',
  'tone': 'playful',
  'caption': caption,
  'hashtags': caption.isEmpty ? <String>[] : ['#cupcakes'],
};

void main() {
  testWidgets('generate populates caption and hashtags, updates count, reveals result', (tester) async {
    final gateway = _TestGateway()..replies.add({
      'status': 'completed',
      'caption': 'Try our cupcakes!',
      'hashtags': ['#cupcakes', '#local'],
      'remaining': 9,
    });
    await _mount(tester, gateway);
    await _enterIdea(tester);
    await _tap(tester, find.text('Generate AI caption & hashtags'));

    expect(_value(tester, 'Caption'), 'Try our cupcakes!');
    expect(_value(tester, 'Hashtags (up to 5, separated by spaces)'), '#cupcakes #local');
    expect(tester.widget<Text>(find.byKey(const ValueKey('caption-attempts'))).data, contains('9 AI attempts remaining'));
    expect(tester.getTopLeft(_field('Caption')).dy, inInclusiveRange(0, 599));
    expect(gateway.requests, hasLength(1));
  });

  testWidgets('opening a saved draft returns to editor with its original values', (tester) async {
    final gateway = _TestGateway(drafts: [_draft()]);
    await _mount(tester, gateway);
    await _tap(tester, find.text('Weekend launch'));

    expect(find.text('Editing saved draft'), findsOneWidget);
    expect(tester.getTopLeft(find.text('Editing saved draft')).dy, inInclusiveRange(0, 599));
    expect(_value(tester, 'Brand name'), 'Saved Bakery');
    expect(_value(tester, 'What would you like to promote?'), 'Weekend launch');
    expect(_value(tester, 'Caption'), 'Our new cupcakes are here!');
    expect(_value(tester, 'Hashtags (up to 5, separated by spaces)'), '#cupcakes');
    expect(gateway.requests, isEmpty);
  });

  testWidgets('idea-only draft gives explicit feedback instead of appearing broken', (tester) async {
    await _mount(tester, _TestGateway(drafts: [_draft(caption: '')]));
    await _tap(tester, find.text('Weekend launch'));

    expect(_value(tester, 'Caption'), isEmpty);
    expect(_value(tester, 'What would you like to promote?'), 'Weekend launch');
    final status = tester.widget<Text>(find.byKey(const ValueKey('caption-status')));
    expect(status.data, contains('no caption yet'));
  });

  testWidgets('failed AI request displays explanation and keeps existing editor text', (tester) async {
    final gateway = _TestGateway()..replies.add({
      'status': 'failed',
      'reason': 'provider_configuration',
      'remaining': 9,
    });
    await _mount(tester, gateway);
    await _enterIdea(tester);
    await _tap(tester, find.text('Generate AI caption & hashtags'));

    expect(_value(tester, 'Caption'), isEmpty);
    expect(tester.widget<Text>(find.byKey(const ValueKey('caption-status'))).data,
        contains('not configured correctly'));
    expect(find.byType(SnackBar), findsOneWidget);
  });

  testWidgets('pending result can be checked with the same request even at zero remaining', (tester) async {
    final gateway = _TestGateway(remaining: 1)..replies.addAll([
      {'status': 'pending', 'remaining': 0},
      {'status': 'completed', 'remaining': 0, 'caption': 'Fresh cupcakes!', 'hashtags': ['#cupcakes']},
    ]);
    await _mount(tester, gateway);
    await _enterIdea(tester);
    await _tap(tester, find.text('Generate AI caption & hashtags'));
    await _tap(tester, find.text('Check AI request'));

    expect(gateway.requests, hasLength(2));
    expect(gateway.requests[0]['requestId'], gateway.requests[1]['requestId']);
    expect(_value(tester, 'Caption'), 'Fresh cupcakes!');
  });
}
