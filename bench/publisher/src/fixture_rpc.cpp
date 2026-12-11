// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Service and action nodes whose payloads scripts/capture-fixtures.ts records.
//
//   fixture_rpc serve   serves /fixture/rpc/{add_two_ints,set_bool,trigger} and the Fibonacci
//                       action /fixture/rpc/fibonacci (goals of an order above 100 are rejected)
//   fixture_rpc call    calls the same interfaces under /fixture/proxy/..., sends one Fibonacci goal
//                       that runs to its result and one that is cancelled, then waits

#include <chrono>
#include <cstdio>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "rclcpp/rclcpp.hpp"
#include "rclcpp_action/rclcpp_action.hpp"

#include "example_interfaces/action/fibonacci.hpp"
#include "example_interfaces/srv/add_two_ints.hpp"
#include "example_interfaces/srv/set_bool.hpp"
#include "example_interfaces/srv/trigger.hpp"

using namespace std::chrono_literals;
using Fibonacci = example_interfaces::action::Fibonacci;
using GoalHandle = rclcpp_action::ServerGoalHandle<Fibonacci>;

namespace
{

// The server rejects goals of a larger order.
constexpr int kMaxOrder = 100;

class Server : public rclcpp::Node
{
public:
  Server()
  : Node("fixture_rpc_server")
  {
    add_ = create_service<example_interfaces::srv::AddTwoInts>(
      "/fixture/rpc/add_two_ints",
      [](const std::shared_ptr<example_interfaces::srv::AddTwoInts::Request> req,
      std::shared_ptr<example_interfaces::srv::AddTwoInts::Response> res) {res->sum = req->a + req->b;});
    set_bool_ = create_service<example_interfaces::srv::SetBool>(
      "/fixture/rpc/set_bool",
      [](const std::shared_ptr<example_interfaces::srv::SetBool::Request> req,
      std::shared_ptr<example_interfaces::srv::SetBool::Response> res) {
        res->success = req->data;
        res->message = req->data ? "enabled \xe2\x9c\x93" : "disabled";
      });
    trigger_ = create_service<example_interfaces::srv::Trigger>(
      "/fixture/rpc/trigger",
      [](const std::shared_ptr<example_interfaces::srv::Trigger::Request>,
      std::shared_ptr<example_interfaces::srv::Trigger::Response> res) {
        res->success = true;
        res->message = "triggered";
      });
    action_ = rclcpp_action::create_server<Fibonacci>(
      this, "/fixture/rpc/fibonacci",
      [](const rclcpp_action::GoalUUID &, std::shared_ptr<const Fibonacci::Goal> goal) {
        return goal->order > kMaxOrder ?
        rclcpp_action::GoalResponse::REJECT : rclcpp_action::GoalResponse::ACCEPT_AND_EXECUTE;
      },
      [](const std::shared_ptr<GoalHandle>) {return rclcpp_action::CancelResponse::ACCEPT;},
      [this](const std::shared_ptr<GoalHandle> gh) {
        std::thread([this, gh]() {execute(gh);}).detach();
      });
  }

private:
  void execute(const std::shared_ptr<GoalHandle> gh)
  {
    auto feedback = std::make_shared<Fibonacci::Feedback>();
    auto result = std::make_shared<Fibonacci::Result>();
    auto & seq = feedback->sequence;
    seq = {0, 1};
    const int order = gh->get_goal()->order;
    for (int i = 1; i < order; ++i) {
      if (gh->is_canceling()) {
        result->sequence = seq;
        gh->canceled(result);
        return;
      }
      seq.push_back(seq[i] + seq[i - 1]);
      gh->publish_feedback(feedback);
      std::this_thread::sleep_for(150ms);
    }
    result->sequence = seq;
    if (gh->is_canceling()) {
      gh->canceled(result);
    } else {
      gh->succeed(result);
    }
  }

  rclcpp::Service<example_interfaces::srv::AddTwoInts>::SharedPtr add_;
  rclcpp::Service<example_interfaces::srv::SetBool>::SharedPtr set_bool_;
  rclcpp::Service<example_interfaces::srv::Trigger>::SharedPtr trigger_;
  rclcpp_action::Server<Fibonacci>::SharedPtr action_;
};

int call()
{
  auto node = std::make_shared<rclcpp::Node>("fixture_rpc_client");
  auto add = node->create_client<example_interfaces::srv::AddTwoInts>("/fixture/proxy/add_two_ints");
  auto set_bool = node->create_client<example_interfaces::srv::SetBool>("/fixture/proxy/set_bool");
  auto trigger = node->create_client<example_interfaces::srv::Trigger>("/fixture/proxy/trigger");
  auto action = rclcpp_action::create_client<Fibonacci>(node, "/fixture/proxy/fibonacci");

  auto spin_for = [&](std::chrono::milliseconds d) {
      const auto end = std::chrono::steady_clock::now() + d;
      while (std::chrono::steady_clock::now() < end) {rclcpp::spin_some(node); std::this_thread::sleep_for(10ms);}
    };

  // Requests repeat until the proxy has captured them.
  for (int round = 0; rclcpp::ok(); ++round) {
    auto r1 = std::make_shared<example_interfaces::srv::AddTwoInts::Request>();
    r1->a = 9007199254740993LL;
    r1->b = -5;
    add->async_send_request(r1);
    auto r2 = std::make_shared<example_interfaces::srv::SetBool::Request>();
    r2->data = true;
    set_bool->async_send_request(r2);
    trigger->async_send_request(std::make_shared<example_interfaces::srv::Trigger::Request>());

    Fibonacci::Goal goal;
    goal.order = 7;
    auto options = rclcpp_action::Client<Fibonacci>::SendGoalOptions();
    options.result_callback = [](const rclcpp_action::ClientGoalHandle<Fibonacci>::WrappedResult &) {};
    action->async_send_goal(goal, options);
    spin_for(2500ms);

    Fibonacci::Goal goal2;
    goal2.order = 30;
    auto fut = action->async_send_goal(goal2, rclcpp_action::Client<Fibonacci>::SendGoalOptions());
    spin_for(600ms);
    if (fut.wait_for(0s) == std::future_status::ready) {
      auto gh = fut.get();
      if (gh) {action->async_cancel_goal(gh);}
    }
    spin_for(1500ms);
    std::printf("fixture_rpc round %d\n", round);
    std::fflush(stdout);
  }
  return 0;
}

}  // namespace

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  const std::string mode = argc > 1 ? argv[1] : "";
  if (mode == "serve") {
    auto server = std::make_shared<Server>();
    std::printf("fixture_rpc serving\n");
    std::fflush(stdout);
    rclcpp::executors::MultiThreadedExecutor exec;
    exec.add_node(server);
    exec.spin();
  } else if (mode == "call") {
    std::printf("fixture_rpc calling\n");
    std::fflush(stdout);
    call();
  } else {
    std::fprintf(stderr, "usage: fixture_rpc serve|call\n");
    return 2;
  }
  rclcpp::shutdown();
  return 0;
}
