import 'package:cloud_functions/cloud_functions.dart';

abstract interface class SocialDraftGateway {
  Future<Map<String, dynamic>> manage(Map<String, dynamic> data);
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data);
}

class SocialDraftService implements SocialDraftGateway {
  final FirebaseFunctions _functions =
      FirebaseFunctions.instanceFor(region: 'us-central1');

  @override
  Future<Map<String, dynamic>> manage(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('manageSocialDrafts').call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  @override
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('generateSocialCaption').call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  static String captionFailure(Object? reason) {
    switch (reason) {
      case 'provider_configuration':
        return 'AI generation is not configured correctly. Contact support; you can still write a caption manually.';
      case 'provider_limit':
        return 'The AI service has reached its usage limit. Try again later or write a caption manually.';
      case 'provider_timeout':
        return 'The AI service took too long to respond. You can try again later.';
      case 'invalid_response':
        return 'AI did not return a usable caption. Try a simpler post idea or write one manually.';
      case 'request_expired':
        return 'The previous request expired before a result was saved. Try again or write a caption manually.';
      case 'provider_refusal':
        return 'AI could not write a caption for this idea. Edit your idea or write a caption manually.';
      default:
        return 'AI could not generate your caption. You can still write and save a caption manually.';
    }
  }

  static String userMessage(Object error) {
    if (error is FirebaseFunctionsException) {
      switch (error.code) {
        case 'unauthenticated':
          return 'Please sign in again.';
        case 'permission-denied':
          return 'This account is not eligible for private Social Studio testing.';
        case 'resource-exhausted':
          return 'The pilot limit has been reached. Check your remaining attempts or delete an old draft if your workspace is full.';
        case 'aborted':
          return 'This draft has changed. Refresh your drafts and reopen it before saving again.';
        case 'invalid-argument':
          return 'Check the draft fields, character limits and hashtags.';
        case 'failed-precondition':
        case 'not-found':
        case 'unimplemented':
          return 'This feature is not available yet. Try again later.';
        case 'unavailable':
        case 'deadline-exceeded':
        case 'cancelled':
          return 'Unable to connect right now. Check your internet connection and try again.';
      }
    }
    return 'Something went wrong. Please try again.';
  }
}
