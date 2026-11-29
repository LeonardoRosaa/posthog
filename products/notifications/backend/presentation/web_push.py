from typing import cast

from drf_spectacular.utils import OpenApiResponse
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.request import Request
from rest_framework.response import Response

from posthog.api.mixins import ValidatedRequest, validated_request
from posthog.api.utils import action
from posthog.egress.web_push import push_service_for_endpoint
from posthog.models import User

from products.notifications.backend.facade.api import (
    register_web_push_subscription,
    remove_web_push_subscription,
    vapid_public_key,
)


class WebPushSubscriptionKeysSerializer(serializers.Serializer):
    p256dh = serializers.CharField(
        max_length=128, help_text="The browser's P-256 public key, base64url encoded, from PushSubscription.toJSON()."
    )
    auth = serializers.CharField(
        max_length=64,
        help_text="The browser's authentication secret, base64url encoded, from PushSubscription.toJSON().",
    )


class WebPushSubscriptionCreateSerializer(serializers.Serializer):
    endpoint = serializers.URLField(
        max_length=1024,
        help_text="The push service URL from PushSubscription.toJSON(). Only the browser push services are accepted.",
    )
    keys = WebPushSubscriptionKeysSerializer(help_text="The keys from PushSubscription.toJSON().")

    def validate_endpoint(self, value: str) -> str:
        if push_service_for_endpoint(value) is None:
            raise serializers.ValidationError("This endpoint is not a supported browser push service.")
        return value


class WebPushUnsubscribeSerializer(serializers.Serializer):
    endpoint = serializers.CharField(
        max_length=1024,
        help_text=(
            "The push service URL of the browser to remove, from PushSubscription.endpoint. "
            "Only the signed-in user's own subscription with this endpoint is removed."
        ),
    )


class WebPushSubscriptionSerializer(serializers.Serializer):
    id = serializers.UUIDField(help_text="ID of the stored subscription.")
    created_at = serializers.DateTimeField(help_text="When this browser first subscribed.")


class WebPushConfigSerializer(serializers.Serializer):
    vapid_public_key = serializers.CharField(
        allow_null=True,
        help_text=(
            "The application server key to pass to PushManager.subscribe(), base64url encoded. "
            "Null when Web Push is not configured on this instance."
        ),
    )


class WebPushSubscriptionViewSet(viewsets.ViewSet):
    """The browsers where the signed-in user receives Web Push notifications. A subscription
    belongs to the user, not to a project."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]
    scope_object = "INTERNAL"

    @validated_request(
        responses={200: OpenApiResponse(response=WebPushConfigSerializer)},
        summary="Get the key browsers subscribe to Web Push with",
    )
    @action(detail=False, methods=["get"], url_path="config")
    def config(self, request: Request) -> Response:
        return Response(WebPushConfigSerializer({"vapid_public_key": vapid_public_key()}).data)

    @validated_request(
        request_serializer=WebPushSubscriptionCreateSerializer,
        responses={201: OpenApiResponse(response=WebPushSubscriptionSerializer)},
        summary="Register this browser for Web Push notifications",
    )
    def create(self, request: ValidatedRequest) -> Response:
        user = cast(User, request.user)
        data = request.validated_data
        subscription = register_web_push_subscription(
            user.id,
            endpoint=data["endpoint"],
            p256dh=data["keys"]["p256dh"],
            auth=data["keys"]["auth"],
            user_agent=request.headers.get("User-Agent", ""),
        )
        return Response(WebPushSubscriptionSerializer(subscription).data, status=status.HTTP_201_CREATED)

    @validated_request(
        request_serializer=WebPushUnsubscribeSerializer,
        responses={204: OpenApiResponse(description="This browser no longer receives the user's notifications.")},
        summary="Stop Web Push notifications on this browser",
        description=(
            "Removes the signed-in user's subscription for this browser, for example when they log out. "
            "Succeeds when there is nothing to remove, so it is safe to call more than once."
        ),
    )
    @action(detail=False, methods=["post"], url_path="unsubscribe")
    def unsubscribe(self, request: ValidatedRequest) -> Response:
        user = cast(User, request.user)
        remove_web_push_subscription(user.id, endpoint=request.validated_data["endpoint"])
        return Response(status=status.HTTP_204_NO_CONTENT)
