import 'package:cloud_functions/cloud_functions.dart';
import 'social_draft_service.dart';

abstract interface class SocialPublishGateway {
  Future<Map<String, dynamic>> status(String draftId);
  Future<Map<String, dynamic>> publish(Map<String, dynamic> data);
}

class SocialPublishService implements SocialPublishGateway {
  final FirebaseFunctions _functions = FirebaseFunctions.instanceFor(region: 'us-central1');

  @override
  Future<Map<String, dynamic>> status(String draftId) async {
    final response = await _functions.httpsCallable('getSocialPublishStatus').call({'draftId': draftId});
    return Map<String, dynamic>.from(response.data as Map);
  }

  @override
  Future<Map<String, dynamic>> publish(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('publishSocialDraft',
      options: HttpsCallableOptions(timeout: const Duration(seconds: 100))).call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  static String userMessage(Object error) {
    if (error is FirebaseFunctionsException) {
      switch (error.code) {
        case 'already-exists':
          return 'This image and caption already have a publishing request. Check Instagram before creating another.';
        case 'failed-precondition':
          return 'Publishing is unavailable. Confirm your Instagram permissions and saved image and caption.';
        case 'invalid-argument':
          return 'Check the saved caption and hashtags. Shorten the caption if the app link does not fit.';
        case 'resource-exhausted':
          return 'The private publishing allowance has been reached.';
        case 'aborted':
          return 'Your saved draft, connected account or app link changed. Refresh and review the complete post first.';
        case 'unavailable':
        case 'deadline-exceeded':
        case 'cancelled':
          return 'Connection lost or status unavailable. Refresh publishing status and check Instagram. Do not submit another post yet.';
      }
    }
    return SocialDraftService.userMessage(error);
  }
}
