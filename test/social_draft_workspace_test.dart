import 'dart:async';

import 'package:brand_next_door/features/social/services/social_draft_service.dart';
import 'package:brand_next_door/features/social/services/social_image_service.dart';
import 'package:brand_next_door/features/social/services/social_publish_service.dart';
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
  final saves = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> manage(Map<String, dynamic> data) async {
    if (data['action'] == 'save') {
      saves.add(Map<String, dynamic>.from(data));
      return {'drafts': [{...data, 'version': (data['expectedVersion'] as int) + 1}], 'captionEnabled': true, 'remaining': remaining};
    }
    return {'drafts': drafts, 'captionEnabled': true, 'remaining': remaining};
  }

  @override
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    requests.add(Map<String, dynamic>.from(data));
    return replies.removeAt(0);
  }
}

const _jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDZooor5Y9o/9k=';
class _TestImageGateway implements SocialImageGateway {
  final requests = <Map<String, dynamic>>[];
  final reads = <Map<String, dynamic>>[];
  @override
  Future<Map<String, dynamic>> read(Map<String, dynamic> data) async {
    reads.add(data);
    if (data['action'] == 'get') {
      return {'enabled': true, 'remaining': 1, 'imageId': data['imageId'], 'status': 'completed', 'imageBase64': _jpeg};
    }
    return {'enabled': true, 'remaining': 2};
  }

  @override
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    requests.add(data);
    return {'status': 'completed', 'remaining': 1, 'imageId': data['requestId'], 'imageBase64': _jpeg};
  }
}

class _TestPublishGateway implements SocialPublishGateway {
  final requests = <Map<String, dynamic>>[];
  String state = 'not_started';
  String footer = '';
  Map<String, dynamic> get result => {
    'enabled': true, 'authorized': true,
    'account': {'id': '12345', 'username': 'test_bakery'},
    'remaining': state == 'not_started' ? 3 : 2,
    'status': state, 'targetUsername': 'test_bakery',
    'targetAccountId': '12345', 'draftVersion': 1, 'postFooter': footer,
  };

  @override
  Future<Map<String, dynamic>> status(String draftId) async => result;

  @override
  Future<Map<String, dynamic>> publish(Map<String, dynamic> data) async {
    requests.add(Map<String, dynamic>.from(data));
    state = 'published';
    return result;
  }
}

Finder _field(String label) => find.byWidgetPredicate(
  (widget) => widget is TextField && widget.decoration?.labelText == label,
);

String _value(WidgetTester tester, String label) =>
    tester.widget<TextField>(_field(label)).controller!.text;

Future<void> _mount(WidgetTester tester, _TestGateway gateway, {_TestImageGateway? images, _TestPublishGateway? publishing}) async {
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
            imageGateway: images,
            publishGateway: publishing,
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

  testWidgets('generate image, preview it, and save only the private image ID', (tester) async {
    final gateway = _TestGateway();
    final images = _TestImageGateway();
    await _mount(tester, gateway, images: images);
    await _enterIdea(tester);
    await _tap(tester, find.text('Generate marketing image'));
    await tester.tap(find.text('Generate image'));
    await tester.pumpAndSettle();

    expect(images.requests, hasLength(1));
    expect(find.byType(Image), findsOneWidget);
    expect(find.textContaining('1 image attempt remaining'), findsOneWidget);
    await _tap(tester, find.text('Preview post'));
    expect(find.text('Social post preview'), findsOneWidget);
    expect(find.textContaining('Preview only'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    await _tap(tester, find.text('Save draft'));
    expect(gateway.saves.single['imageId'], images.requests.single['requestId']);
    expect(gateway.saves.single.containsKey('imageBase64'), isFalse);
  });

  testWidgets('reopening saved image draft obtains image without generating again', (tester) async {
    final images = _TestImageGateway();
    final gateway = _TestGateway(drafts: [{..._draft(), 'imageId': '00000000000000000000000000000008', 'visualBrief': 'Warm colours'}]);
    await _mount(tester, gateway, images: images);
    await _tap(tester, find.text('Weekend launch'));
    expect(_value(tester, 'Visual direction (optional)'), 'Warm colours');
    expect(images.reads.where((data) => data['action'] == 'get'), hasLength(1));
    expect(images.requests, isEmpty);
    expect(find.byType(Image), findsOneWidget);
  });

  testWidgets('publish needs review and confirms the app CTA with the saved IDs', (tester) async {
    final publisher = _TestPublishGateway()..footer = 'Find this brand on the Brand Next Door app.\nApp availability & download: https://brandnextdoor-app.web.app/';
    final gateway = _TestGateway(drafts: [{..._draft(), 'imageId': '00000000000000000000000000000008'}]);
    await _mount(tester, gateway, images: _TestImageGateway(), publishing: publisher);
    await _tap(tester, find.text('Weekend launch'));
    expect(find.textContaining('3 pilot publishing requests remaining'), findsOneWidget);
    await _tap(tester, find.text('Preview post'));
    expect(find.text(publisher.footer), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    await _tap(tester, find.text('Publish to Instagram'));
    expect(find.text('Publish to @test_bakery?'), findsOneWidget);
    expect(find.text(publisher.footer), findsOneWidget);
    expect(find.text('AI-generated illustration.'), findsOneWidget);
    expect(publisher.requests, isEmpty);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(publisher.requests, isEmpty);
    await _tap(tester, find.text('Publish to Instagram'));
    await tester.tap(find.text('Publish now'));
    await tester.pumpAndSettle();
    expect(publisher.requests.single, {
      'action': 'start', 'draftId': _draft()['id'], 'expectedVersion': 1,
      'confirmed': true, 'accountId': '12345', 'expectedFooter': publisher.footer,
    });
    expect(find.textContaining('Published to @test_bakery'), findsOneWidget);
    expect(find.text('Publish to Instagram'), findsNothing);
  });

  testWidgets('dirty saved draft cannot publish; unknown post only offers status check', (tester) async {
    final publisher = _TestPublishGateway();
    final gateway = _TestGateway(drafts: [{..._draft(), 'imageId': '00000000000000000000000000000008'}]);
    await _mount(tester, gateway, images: _TestImageGateway(), publishing: publisher);
    await _tap(tester, find.text('Weekend launch'));
    final caption = _field('Caption');
    await tester.ensureVisible(caption);
    await tester.enterText(caption, 'Edited unsaved caption');
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('publish-now'))).onPressed, isNull);
    publisher.state = 'unknown';
    await _tap(tester, find.text('Refresh publishing status'));
    expect(find.text('Publish to Instagram'), findsNothing);
    await _tap(tester, find.text('Check Instagram status'));
    expect(publisher.requests.single, {'action': 'check', 'draftId': _draft()['id']});
  });

}
